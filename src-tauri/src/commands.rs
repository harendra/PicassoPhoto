use crate::cloud_backup;
use crate::db::{self, Database};
use crate::media;
use crate::models::*;
use crate::watcher::LibraryWatcher;
use crate::write_bootstrap_data_dir;
use chrono::{DateTime, Datelike, Duration, Timelike, Utc};
use image::ImageFormat;
use rusqlite::params;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;
use walkdir::WalkDir;

pub struct AppState {
    pub db: Arc<Database>,
    pub watcher: Arc<LibraryWatcher>,
    pub scan_cancellations: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub import_cancellations: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub active_import_status: Arc<Mutex<Option<ImportProgressEvent>>>,
    pub default_data_dir: PathBuf,
    pub is_portable: bool,
    pub pending_data_dir: Mutex<Option<String>>,
    pub startup_open_file: Mutex<Option<String>>,
    pub oauth_cancellation: Mutex<Option<Arc<AtomicBool>>>,
}

#[tauri::command]
pub fn folders_list(state: State<'_, AppState>) -> Result<Vec<LibraryFolder>, String> {
    state.db.list_folders()
}

#[tauri::command]
pub fn folders_add(
    app: AppHandle,
    state: State<'_, AppState>,
    root_path: String,
    is_recursive: bool,
    watch_enabled: bool,
    exclude_from_duplicate_alerts: Option<bool>,
) -> Result<LibraryFolder, String> {
    // Register with overlap deduplication: subfolders of already-indexed recursive folders reuse existing data!
    let reg = state.db.register_folder_dedup(
        &root_path,
        is_recursive,
        watch_enabled,
        exclude_from_duplicate_alerts.unwrap_or(false),
    )?;
    let folder = reg.folder;

    // Clean up watchers/scans for any narrower child folders absorbed into a newly added parent root
    for old_id in &reg.absorbed_folder_ids {
        if let Ok(map) = state.scan_cancellations.lock() {
            if let Some(flag) = map.get(old_id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
        state.watcher.unwatch_folder(old_id);
    }

    if watch_enabled {
        let _ = state.watcher.watch_folder(
            app.clone(),
            Arc::clone(&state.db),
            folder.id.clone(),
            folder.root_path.clone(),
            folder.is_recursive,
        );
    }

    // If this folder (or a parent covering this subfolder) is already indexed, reuse existing data — no duplicate scan!
    if reg.reused_existing {
        return Ok(folder);
    }

    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = state.scan_cancellations.lock() {
        map.insert(folder.id.clone(), Arc::clone(&cancel_flag));
    }

    let db = Arc::clone(&state.db);
    let fid = folder.id.clone();
    let app_bg = app.clone();
    let app_thumbs = app.clone();
    std::thread::spawn(move || {
        let _ = db.scan_folder_with_progress(
            &fid,
            cancel_flag,
            |progress| {
                let _ = app_bg.emit("library://scan-progress", progress);
            },
            |asset_ids| {
                let _ = app_thumbs.emit("library://thumbs-updated", asset_ids);
            },
        );
    });

    Ok(folder)
}

#[tauri::command]
pub fn folders_remove(state: State<'_, AppState>, folder_id: String) -> Result<(), String> {
    if let Ok(mut map) = state.scan_cancellations.lock() {
        if let Some(flag) = map.remove(&folder_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }
    state.watcher.unwatch_folder(&folder_id);
    state.db.remove_folder(&folder_id)
}

#[tauri::command]
pub fn folders_rescan(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_id: String,
) -> Result<usize, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = state.scan_cancellations.lock() {
        map.insert(folder_id.clone(), Arc::clone(&cancel_flag));
    }
    let db = Arc::clone(&state.db);
    let app_thumbs = app.clone();
    std::thread::spawn(move || {
        let _ = db.scan_folder_with_progress(
            &folder_id,
            cancel_flag,
            |progress| {
                let _ = app.emit("library://scan-progress", progress);
            },
            |asset_ids| {
                let _ = app_thumbs.emit("library://thumbs-updated", asset_ids);
            },
        );
    });
    Ok(0)
}

#[tauri::command]
pub fn folders_cancel_scan(state: State<'_, AppState>, folder_id: String) -> Result<(), String> {
    if let Ok(map) = state.scan_cancellations.lock() {
        if let Some(flag) = map.get(&folder_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn assets_query(
    state: State<'_, AppState>,
    params: AssetQueryParams,
) -> Result<Vec<Asset>, String> {
    state.db.query_assets(&params)
}

fn sanitize_album_name(raw: &str) -> String {
    raw.trim()
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_")
}

fn should_skip_walk_path(path: &Path) -> bool {
    let s = path.to_string_lossy();
    s.contains(".photoapp_trash")
        || s.contains("$RECYCLE.BIN")
        || s.contains("System Volume Information")
}

fn inspect_camera_mount_root(mount_root: &Path) -> Option<DetectedCameraCard> {
    let dcim = mount_root.join("DCIM");
    let has_dcim = dcim.is_dir();
    let has_sony_m4root = mount_root.join("PRIVATE").join("M4ROOT").is_dir();
    let has_avchd = mount_root.join("PRIVATE").join("AVCHD").is_dir();
    let has_mp_root = mount_root.join("MP_ROOT").is_dir();
    if !has_dcim && !has_sony_m4root && !has_avchd && !has_mp_root {
        return None;
    }
    // If card also stores videos outside DCIM (e.g. Sony M4ROOT/AVCHD/MP_ROOT), select card root so videos are included;
    // otherwise select DCIM directly for fastest scan.
    let preferred_path = if has_dcim && !has_sony_m4root && !has_avchd && !has_mp_root {
        dcim
    } else {
        mount_root.to_path_buf()
    };
    let drive_root = mount_root.to_string_lossy().to_string();
    let path_str = preferred_path.to_string_lossy().to_string();
    let label = format!("Camera Card ({})", path_str);
    Some(DetectedCameraCard {
        path: path_str,
        label,
        drive_root,
    })
}

/// Detect mounted camera SD / CFexpress cards (DCIM, Sony M4ROOT, AVCHD, MP_ROOT).
#[tauri::command]
pub fn imports_detect_camera_cards() -> Result<Vec<DetectedCameraCard>, String> {
    let mut cards = Vec::new();

    #[cfg(target_os = "windows")]
    {
        for letter in b'D'..=b'Z' {
            let root = PathBuf::from(format!("{}:\\", letter as char));
            if root.exists() {
                if let Some(card) = inspect_camera_mount_root(&root) {
                    cards.push(card);
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(entries) = fs::read_dir("/Volumes") {
            for entry in entries.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name == "Macintosh HD" {
                        continue;
                    }
                }
                if p.is_dir() {
                    if let Some(card) = inspect_camera_mount_root(&p) {
                        cards.push(card);
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let mut search_roots = vec![PathBuf::from("/mnt")];
        if let Ok(user) = std::env::var("USER") {
            search_roots.push(PathBuf::from(format!("/media/{}", user)));
            search_roots.push(PathBuf::from(format!("/run/media/{}", user)));
        }
        for base in search_roots {
            if let Ok(entries) = fs::read_dir(&base) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        if let Some(card) = inspect_camera_mount_root(&p) {
                            cards.push(card);
                        }
                    }
                }
            }
        }
    }

    Ok(cards)
}

/// Extract lowercase stem and optional base stem (stripping `_[0-9a-f]{6}` import rename suffix).
fn canonical_media_stems_lower(file_name: &str) -> (String, Option<String>) {
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .to_ascii_lowercase();
    let base = stem.rsplit_once('_').and_then(|(prefix, suffix)| {
        if !prefix.is_empty() && suffix.len() == 6 && suffix.chars().all(|c| c.is_ascii_hexdigit()) {
            Some(prefix.to_string())
        } else {
            None
        }
    });
    (stem, base)
}

/// Load `(lowercase_stem, file_size_bytes)` + fast content hashes from active library assets.
/// Avoids opening/seeking brand-new camera RAW files that merely share padded byte lengths!
fn load_library_dup_index(
    db: &Database,
) -> (
    std::collections::HashSet<(String, u64)>,
    std::collections::HashSet<String>,
) {
    let Ok(conn) = db.conn.lock() else {
        return Default::default();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT file_name, file_size_bytes, sha256_hash FROM assets WHERE sha256_hash != '' AND is_trashed = 0",
    ) else {
        return Default::default();
    };
    let mut stem_sizes = std::collections::HashSet::new();
    let mut hashes = std::collections::HashSet::new();
    if let Ok(rows) = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
        ))
    }) {
        for row in rows.flatten() {
            if row.1 >= 0 {
                let sz = row.1 as u64;
                let (stem, base_opt) = canonical_media_stems_lower(&row.0);
                stem_sizes.insert((stem, sz));
                if let Some(base) = base_opt {
                    stem_sizes.insert((base, sz));
                }
            }
            hashes.insert(row.2);
        }
    }
    (stem_sizes, hashes)
}

#[inline]
fn is_card_file_in_library(
    path: &Path,
    file_name: &str,
    file_sz: u64,
    stem_sizes: &std::collections::HashSet<(String, u64)>,
    hashes: &std::collections::HashSet<String>,
) -> bool {
    let (stem, _) = canonical_media_stems_lower(file_name);
    if !stem_sizes.contains(&(stem, file_sz)) {
        return false;
    }
    match media::compute_fast_fingerprint(path) {
        Ok(fp) => hashes.contains(&fp),
        Err(_) => false,
    }
}

#[cfg(target_os = "windows")]
mod win32_copy {
    use super::*;
    use std::os::windows::ffi::OsStrExt;

    const PROGRESS_CONTINUE: u32 = 0;
    const PROGRESS_CANCEL: u32 = 1;
    const ERROR_REQUEST_ABORTED: i32 = 1235;

    type LpProgressRoutine = unsafe extern "system" fn(
        total_file_size: i64,
        total_bytes_transferred: i64,
        stream_size: i64,
        stream_bytes_transferred: i64,
        dw_stream_number: u32,
        dw_callback_reason: u32,
        h_source_file: usize,
        h_destination_file: usize,
        lp_data: *mut std::ffi::c_void,
    ) -> u32;

    #[link(name = "kernel32")]
    extern "system" {
        fn CopyFileExW(
            lpExistingFileName: *const u16,
            lpNewFileName: *const u16,
            lpProgressRoutine: Option<LpProgressRoutine>,
            lpData: *mut std::ffi::c_void,
            pbCancel: *const i32,
            dwCopyFlags: u32,
        ) -> i32;
    }

    struct ProgressCtx<'a> {
        cancel_flag: &'a AtomicBool,
        transferred_bytes: &'a AtomicU64,
        effective_bytes: &'a AtomicU64,
        last_stream_bytes: u64,
        on_progress: &'a mut dyn FnMut(),
    }

    unsafe extern "system" fn progress_routine(
        _total_file_size: i64,
        _total_bytes_transferred: i64,
        _stream_size: i64,
        stream_bytes_transferred: i64,
        _dw_stream_number: u32,
        _dw_callback_reason: u32,
        _h_source_file: usize,
        _h_destination_file: usize,
        lp_data: *mut std::ffi::c_void,
    ) -> u32 {
        if lp_data.is_null() {
            return PROGRESS_CONTINUE;
        }
        let ctx = &mut *(lp_data as *mut ProgressCtx);
        if ctx.cancel_flag.load(Ordering::Relaxed) {
            return PROGRESS_CANCEL;
        }
        let cur = stream_bytes_transferred.max(0) as u64;
        if cur > ctx.last_stream_bytes {
            let delta = cur - ctx.last_stream_bytes;
            ctx.last_stream_bytes = cur;
            ctx.transferred_bytes.fetch_add(delta, Ordering::Relaxed);
            ctx.effective_bytes.fetch_add(delta, Ordering::Relaxed);
            (ctx.on_progress)();
        }
        PROGRESS_CONTINUE
    }

    fn encode_win32_path(path: &Path) -> Vec<u16> {
        let raw: Vec<u16> = path.as_os_str().encode_wide().collect();
        // Automatically apply extended-length `\\?\` prefix for long paths (>= 248 chars)
        if raw.len() >= 248 && !path.to_string_lossy().starts_with(r"\\?\") {
            let s = path.to_string_lossy().replace('/', r"\");
            let prefixed = format!(r"\\?\{}", s);
            std::ffi::OsStr::new(&prefixed)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        } else {
            raw.into_iter().chain(std::iter::once(0)).collect()
        }
    }

    pub fn copy_file_native(
        src: &Path,
        dst: &Path,
        expected_size: u64,
        cancel_flag: &AtomicBool,
        transferred_bytes: &AtomicU64,
        effective_bytes: &AtomicU64,
        on_progress: &mut dyn FnMut(),
    ) -> Result<u64, String> {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("cancelled".to_string());
        }
        let src_w = encode_win32_path(src);
        let dst_w = encode_win32_path(dst);
        let cancel_int: i32 = 0;
        let mut ctx = ProgressCtx {
            cancel_flag,
            transferred_bytes,
            effective_bytes,
            last_stream_bytes: 0,
            on_progress,
        };
        let ok = unsafe {
            CopyFileExW(
                src_w.as_ptr(),
                dst_w.as_ptr(),
                Some(progress_routine),
                (&mut ctx as *mut ProgressCtx) as *mut std::ffi::c_void,
                &cancel_int,
                0,
            )
        };
        if ok == 0 {
            let err = std::io::Error::last_os_error();
            let _ = fs::remove_file(dst);
            if cancel_flag.load(Ordering::Relaxed) || err.raw_os_error() == Some(ERROR_REQUEST_ABORTED) {
                return Err("cancelled".to_string());
            }
            return Err(err.to_string());
        }
        if expected_size > ctx.last_stream_bytes {
            let rem = expected_size - ctx.last_stream_bytes;
            transferred_bytes.fetch_add(rem, Ordering::Relaxed);
            effective_bytes.fetch_add(rem, Ordering::Relaxed);
        }
        Ok(ctx.last_stream_bytes.max(expected_size))
    }
}

#[cfg(not(target_os = "windows"))]
fn copy_file_portable(
    src: &Path,
    dst: &Path,
    expected_size: u64,
    mtime: Option<std::time::SystemTime>,
    cancel_flag: &AtomicBool,
    transferred_bytes: &AtomicU64,
    effective_bytes: &AtomicU64,
    on_progress: &mut dyn FnMut(),
) -> Result<u64, String> {
    let mut reader = fs::File::open(src).map_err(|e| e.to_string())?;
    let mut writer = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(dst)
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 4 * 1024 * 1024];
    let mut written: u64 = 0;
    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(writer);
            let _ = fs::remove_file(dst);
            return Err("cancelled".to_string());
        }
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        writer.write_all(&buf[..n]).map_err(|e| {
            let _ = fs::remove_file(dst);
            e.to_string()
        })?;
        let chunk = n as u64;
        written += chunk;
        transferred_bytes.fetch_add(chunk, Ordering::Relaxed);
        effective_bytes.fetch_add(chunk, Ordering::Relaxed);
        on_progress();
    }
    if let Some(mt) = mtime {
        let _ = writer.set_modified(mt);
    }
    if expected_size > written {
        effective_bytes.fetch_add(expected_size - written, Ordering::Relaxed);
    }
    Ok(written)
}

/// Native OS high-throughput file copy (`kernel32!CopyFileExW` on Windows, 4 MB streaming on macOS/Linux)
/// with lock-free atomic byte progress, automatic timestamp preservation, and instant mid-file cancellation.
#[allow(unused_variables)]
fn os_copy_file_with_progress(
    src: &Path,
    dst: &Path,
    expected_size: u64,
    mtime: Option<std::time::SystemTime>,
    cancel_flag: &AtomicBool,
    transferred_bytes: &AtomicU64,
    effective_bytes: &AtomicU64,
    on_progress: &mut dyn FnMut(),
) -> Result<u64, String> {
    #[cfg(target_os = "windows")]
    {
        win32_copy::copy_file_native(
            src,
            dst,
            expected_size,
            cancel_flag,
            transferred_bytes,
            effective_bytes,
            on_progress,
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        copy_file_portable(
            src,
            dst,
            expected_size,
            mtime,
            cancel_flag,
            transferred_bytes,
            effective_bytes,
            on_progress,
        )
    }
}

/// Returns true if `dst` already exists with `dst_size == src_size` and matching fast content fingerprint.
fn is_exact_same_file_known_size(src: &Path, dst: &Path, src_size: u64, dst_size: u64) -> bool {
    if dst_size != src_size {
        return false;
    }
    if src_size == 0 {
        return true;
    }
    match (
        media::compute_fast_fingerprint(src),
        media::compute_fast_fingerprint(dst),
    ) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Returns true if `dst` already exists and has identical size + fast content fingerprint as `src`.
fn is_exact_same_file(src: &Path, dst: &Path, src_size: u64) -> bool {
    let Ok(dst_meta) = fs::metadata(dst) else {
        return false;
    };
    if !dst_meta.is_file() {
        return false;
    }
    is_exact_same_file_known_size(src, dst, src_size, dst_meta.len())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DestFileState {
    AlreadyCopied,
    PartialInterruptedCopy,
    DifferentPhotoCollide,
}

/// Fast resume/collision classifier for an existing file in the destination folder:
/// - `O(1)` zero-I/O fast path when `dst_size == src_size` and timestamps match within exFAT 3s window
/// - Detects truncated partial leftovers (`0 < dst_size < src_size` with matching 64 KB header) so
///   restarting after a hard stop/crash cleanly replaces the partial file instead of duplicating it
/// - Never overwrites a genuinely different photo that happens to share the same filename
fn classify_existing_dest_file(
    src: &Path,
    src_size: u64,
    src_mtime: Option<std::time::SystemTime>,
    dst: &Path,
    dst_size: u64,
    dst_mtime: Option<std::time::SystemTime>,
) -> DestFileState {
    if dst_size == 0 && src_size > 0 {
        return DestFileState::PartialInterruptedCopy;
    }
    if dst_size == src_size {
        if src_size == 0 {
            return DestFileState::AlreadyCopied;
        }
        if let (Some(sm), Some(dm)) = (src_mtime, dst_mtime) {
            let diff = sm
                .duration_since(dm)
                .or_else(|_| dm.duration_since(sm))
                .map(|d| d.as_secs())
                .unwrap_or(u64::MAX);
            // exFAT stores LastWriteTime at 2-second granularity; CopyFileExW preserves LastWriteTime!
            if diff <= 3 {
                return DestFileState::AlreadyCopied;
            }
        }
        if is_exact_same_file_known_size(src, dst, src_size, dst_size) {
            return DestFileState::AlreadyCopied;
        }
        return DestFileState::DifferentPhotoCollide;
    }
    if dst_size < src_size {
        let check_len = (dst_size as usize).min(64 * 1024);
        if check_len > 0 {
            if let (Ok(mut sf), Ok(mut df)) = (fs::File::open(src), fs::File::open(dst)) {
                let mut sbuf = vec![0u8; check_len];
                let mut dbuf = vec![0u8; check_len];
                if sf.read_exact(&mut sbuf).is_ok()
                    && df.read_exact(&mut dbuf).is_ok()
                    && sbuf == dbuf
                {
                    return DestFileState::PartialInterruptedCopy;
                }
            }
        }
    }
    DestFileState::DifferentPhotoCollide
}

fn compute_import_target_dir(
    dst_root: &Path,
    folder_structure: &str,
    album: &str,
    media_type: &str,
    mtime: Option<std::time::SystemTime>,
) -> PathBuf {
    let dt = mtime.map(DateTime::<Utc>::from).unwrap_or_else(Utc::now);
    let y = dt.format("%Y").to_string();
    let m = dt.format("%m").to_string();
    let d = dt.format("%d").to_string();

    let date_dir = match folder_structure {
        "album/YYYYMMDD" => dst_root.join(album).join(format!("{}{}{}", y, m, d)),
        "album/YYYY/MM/DD" => dst_root.join(album).join(&y).join(&m).join(&d),
        _ => dst_root.join(&y).join(&m).join(&d),
    };
    let type_bucket = match media_type {
        "raw" => "RAW",
        "video" => "Video",
        _ => "JPEG",
    };
    date_dir.join(type_bucket)
}

/// Preview how many photos & videos (and rough size) are waiting to be imported from `source_drive`.
/// Checks both already-copied files in `target_root_path` (for instant resume preview) and library duplicates!
#[tauri::command]
pub async fn imports_preview_source(
    state: State<'_, AppState>,
    source_drive: String,
    skip_duplicates: bool,
    target_root_path: Option<String>,
    folder_structure: Option<String>,
    album_name: Option<String>,
) -> Result<ImportSourcePreview, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let src = Path::new(&source_drive);
        if !src.exists() {
            return Err(format!("Source path does not exist: {}", source_drive));
        }

        let (existing_stem_sizes, existing_hashes) = if skip_duplicates {
            load_library_dup_index(&db)
        } else {
            Default::default()
        };

        let dst_root_opt = target_root_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let structure = folder_structure.unwrap_or_else(|| "YYYY/MM/DD".to_string());
        let album_clean = {
            let a = sanitize_album_name(album_name.as_deref().unwrap_or("Imported"));
            if a.is_empty() {
                "Imported".to_string()
            } else {
                a
            }
        };
        let mut dest_dir_cache: HashMap<
            PathBuf,
            HashMap<String, (PathBuf, u64, Option<std::time::SystemTime>)>,
        > = HashMap::new();

        let mut total_photos = 0usize;
        let mut raw_count = 0usize;
        let mut jpeg_count = 0usize;
        let mut total_videos = 0usize;
        let mut total_bytes = 0u64;
        let mut new_photos = 0usize;
        let mut new_videos = 0usize;
        let mut new_bytes = 0u64;
        let mut duplicate_count = 0usize;
        let mut duplicate_bytes = 0u64;

        for entry in WalkDir::new(src).into_iter().filter_map(|e| e.ok()) {
            let path = entry.path();
            if !path.is_file() || should_skip_walk_path(path) {
                continue;
            }
            let Some((media_type, _)) = media::classify_media(path) else {
                continue;
            };
            let meta = entry.metadata().ok();
            let sz = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let mtime = meta.and_then(|m| m.modified().ok());
            total_bytes = total_bytes.saturating_add(sz);
            let is_video = media_type == "video";
            if is_video {
                total_videos += 1;
            } else {
                total_photos += 1;
                if media_type == "raw" {
                    raw_count += 1;
                } else {
                    jpeg_count += 1;
                }
            }

            let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");

            // 1. Check if already copied into destination folder (e.g. resuming a halted copy!)
            let mut already_in_dest = false;
            if let Some(ref dst_root) = dst_root_opt {
                let target_dir =
                    compute_import_target_dir(dst_root, &structure, &album_clean, media_type, mtime);
                let dir_map = dest_dir_cache.entry(target_dir.clone()).or_insert_with(|| {
                    let mut map = HashMap::new();
                    if let Ok(rd) = fs::read_dir(&target_dir) {
                        for de in rd.flatten() {
                            if let Ok(dm) = de.metadata() {
                                if dm.is_file() {
                                    map.insert(
                                        de.file_name().to_string_lossy().to_ascii_lowercase(),
                                        (de.path(), dm.len(), dm.modified().ok()),
                                    );
                                }
                            }
                        }
                    }
                    map
                });
                if let Some((dst_p, dst_sz, dst_mt)) = dir_map.get(&file_name.to_ascii_lowercase()) {
                    if classify_existing_dest_file(path, sz, mtime, dst_p, *dst_sz, *dst_mt)
                        == DestFileState::AlreadyCopied
                    {
                        already_in_dest = true;
                    }
                }
            }

            let is_dup = already_in_dest
                || (skip_duplicates
                    && is_card_file_in_library(
                        path,
                        file_name,
                        sz,
                        &existing_stem_sizes,
                        &existing_hashes,
                    ));

            if is_dup {
                duplicate_count += 1;
                duplicate_bytes = duplicate_bytes.saturating_add(sz);
            } else {
                new_bytes = new_bytes.saturating_add(sz);
                if is_video {
                    new_videos += 1;
                } else {
                    new_photos += 1;
                }
            }
        }

        Ok(ImportSourcePreview {
            source_path: source_drive,
            total_photos,
            raw_count,
            jpeg_count,
            total_videos,
            total_files: total_photos + total_videos,
            total_bytes,
            new_photos,
            new_videos,
            new_files: new_photos + new_videos,
            new_bytes,
            duplicate_count,
            duplicate_bytes,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Check whether `target_root_path` is already inside the photo library and whether `album_name` already exists.
#[tauri::command]
pub fn imports_check_destination(
    state: State<'_, AppState>,
    target_root_path: String,
    album_name: Option<String>,
) -> Result<ImportDestinationCheck, String> {
    let trimmed_dest = target_root_path.trim();
    let covering = if !trimmed_dest.is_empty() {
        state.db.find_covering_folder(trimmed_dest)?
    } else {
        None
    };

    let (album_exists, existing_album_path) = if let Some(raw_album) = album_name.as_deref() {
        let sanitized = sanitize_album_name(raw_album);
        if !sanitized.is_empty() && !trimmed_dest.is_empty() {
            let candidate = Path::new(trimmed_dest).join(&sanitized);
            if candidate.exists() && candidate.is_dir() {
                (true, Some(candidate.to_string_lossy().to_string()))
            } else {
                // Case-insensitive subfolder check on case-sensitive filesystems as well
                let target_lower = sanitized.to_ascii_lowercase();
                let found = fs::read_dir(trimmed_dest)
                    .ok()
                    .and_then(|rd| {
                        rd.flatten().find_map(|entry| {
                            let p = entry.path();
                            if p.is_dir() {
                                let name = p.file_name()?.to_str()?;
                                if name.to_ascii_lowercase() == target_lower {
                                    return Some(p.to_string_lossy().to_string());
                                }
                            }
                            None
                        })
                    });
                match found {
                    Some(p) => (true, Some(p)),
                    None => (false, None),
                }
            }
        } else {
            (false, None)
        }
    } else {
        (false, None)
    };

    Ok(ImportDestinationCheck {
        is_in_library: covering.is_some(),
        covering_folder_name: covering.map(|f| f.name),
        album_exists,
        existing_album_path,
    })
}

/// Start a non-blocking background Camera Import so the entire app stays usable while copying.
/// Streams live `library://import-progress` events and supports cancellation via `imports_cancel`.
#[tauri::command]
pub fn imports_start(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ImportRequest,
) -> Result<ImportProgressEvent, String> {
    let src = Path::new(&req.source_drive);
    let dst_root = Path::new(&req.target_root_path);
    if !src.exists() {
        return Err(format!("Source path does not exist: {}", req.source_drive));
    }
    fs::create_dir_all(dst_root).map_err(|e| e.to_string())?;

    // Check if an import is already actively running
    if let Ok(guard) = state.active_import_status.lock() {
        if let Some(ref active) = *guard {
            if !active.done {
                return Err("A Camera Import copy is already in progress. Check 'Copy in progress' in the sidebar.".to_string());
            }
        }
    }

    // Decide whether copied files should be indexed into the library:
    // - If destination is already covered by a library folder, index into that existing folder.
    // - Otherwise, only register & watch the destination folder when `req.add_to_library` is true!
    let target_folder_id: Option<String> =
        if let Some(existing) = state.db.find_covering_folder(&req.target_root_path)? {
            Some(existing.id)
        } else if req.add_to_library {
            let reg = state
                .db
                .register_folder_dedup(&req.target_root_path, true, true, false)?;
            let folder = reg.folder;
            for old_id in &reg.absorbed_folder_ids {
                if let Ok(mut map) = state.scan_cancellations.lock() {
                    if let Some(flag) = map.remove(old_id) {
                        flag.store(true, Ordering::Relaxed);
                    }
                }
                state.watcher.unwatch_folder(old_id);
            }
            let _ = state.watcher.watch_folder(
                app.clone(),
                Arc::clone(&state.db),
                folder.id.clone(),
                folder.root_path.clone(),
                folder.is_recursive,
            );
            Some(folder.id)
        } else {
            None
        };

    let job_id = Uuid::new_v4().to_string();
    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = state.import_cancellations.lock() {
        map.insert(job_id.clone(), Arc::clone(&cancel_flag));
    }

    let started_at = Utc::now().to_rfc3339();
    let initial_status = ImportProgressEvent {
        job_id: job_id.clone(),
        source_drive: req.source_drive.clone(),
        target_root_path: req.target_root_path.clone(),
        album_name: req.album_name.clone(),
        add_to_library: target_folder_id.is_some(),
        phase: "scanning".to_string(),
        total_files: 0,
        processed_files: 0,
        remaining_files: 0,
        copied_count: 0,
        skipped_duplicates: 0,
        geotagged_count: 0,
        error_count: 0,
        total_bytes: 0,
        copied_bytes: 0,
        bytes_per_sec: 0,
        eta_seconds: None,
        elapsed_seconds: 0,
        current_file: "Scanning camera card...".to_string(),
        current_dest_path: String::new(),
        current_media_type: String::new(),
        recent_files: Vec::new(),
        errors: Vec::new(),
        started_at: started_at.clone(),
        done: false,
        cancelled: false,
    };

    if let Ok(mut guard) = state.active_import_status.lock() {
        *guard = Some(initial_status.clone());
    }
    let _ = app.emit("library://import-progress", &initial_status);

    let db = Arc::clone(&state.db);
    let watcher_bg = Arc::clone(&state.watcher);
    let status_store = Arc::clone(&state.active_import_status);
    let app_bg = app.clone();
    let jid = job_id.clone();

    std::thread::spawn(move || {
        // Pause live ReadDirectoryChangesW per-file indexing during bulk copy + batch scan
        // so destination HDD/SSD writes never contend with concurrent background reads/SQLite locks!
        let _watcher_pause = watcher_bg.pause_guard();

        let mut status = initial_status;
        let emit_status = |st: &ImportProgressEvent| {
            if let Ok(mut g) = status_store.lock() {
                *g = Some(st.clone());
            }
            let _ = app_bg.emit("library://import-progress", st);
        };

        // 1. Fast directory-only discovery pass (zero file opens on the camera card!)
        let mut discovered: Vec<(PathBuf, &'static str, u64, Option<std::time::SystemTime>)> =
            Vec::new();
        let mut total_bytes = 0u64;
        for entry in WalkDir::new(&req.source_drive)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            let path = entry.path();
            if !path.is_file() || should_skip_walk_path(path) {
                continue;
            }
            let Some((media_type, _)) = media::classify_media(path) else {
                continue;
            };
            if !req.media_types.is_empty()
                && !req
                    .media_types
                    .iter()
                    .any(|m| m.eq_ignore_ascii_case(media_type) || (m == "jpeg" && media_type == "image"))
            {
                continue;
            }
            let meta = entry.metadata().ok();
            let sz = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let mtime = meta.and_then(|m| m.modified().ok());
            total_bytes = total_bytes.saturating_add(sz);
            discovered.push((path.to_path_buf(), media_type, sz, mtime));
        }

        let total_files = discovered.len();
        status.total_files = total_files;
        status.remaining_files = total_files;
        status.total_bytes = total_bytes;
        status.phase = "scanning".to_string();
        status.current_file = if total_files > 0 {
            "Checking destination for already-copied files...".to_string()
        } else {
            "No eligible photos or videos found".to_string()
        };
        emit_status(&status);

        // 2. UP-FRONT PRE-FLIGHT RESUME & DUPLICATE CHECK (runs BEFORE `copy_start`!):
        //    - Scans existing destination folders first so halted/resumed imports skip all
        //      already-copied files in milliseconds (O(1) size + mtime check, zero card opens!)
        //      and cleanly replace any interrupted partial file before streaming the remaining queue.
        //    - Also skips library duplicates via `(stem, size)` + fingerprint when `skip_duplicates` is set.
        let (existing_stem_sizes, existing_hashes) = if req.skip_duplicates {
            load_library_dup_index(&db)
        } else {
            Default::default()
        };

        let dst_root = PathBuf::from(&req.target_root_path);
        let fallback_loc = match (req.fallback_lat, req.fallback_lon) {
            (Some(lat), Some(lon)) => Some((lat, lon, req.fallback_place_name.clone())),
            _ => None,
        };
        let album = sanitize_album_name(req.album_name.as_deref().unwrap_or("Imported"));
        let album = if album.is_empty() {
            "Imported".to_string()
        } else {
            album
        };

        discovered.sort_by(|a, b| a.0.cmp(&b.0));

        struct PlannedCopyItem {
            src_path: PathBuf,
            dest_file: PathBuf,
            file_name: String,
            media_type: &'static str,
            file_sz: u64,
            mtime: Option<std::time::SystemTime>,
        }

        let mut existing_in_dest_dirs: HashMap<
            PathBuf,
            HashMap<String, (PathBuf, u64, Option<std::time::SystemTime>)>,
        > = HashMap::new();
        let mut dir_create_errors: HashMap<PathBuf, String> = HashMap::new();

        let mut remaining_queue: Vec<PlannedCopyItem> = Vec::with_capacity(discovered.len());
        let mut upfront_skipped_count = 0usize;
        let mut upfront_skipped_bytes = 0u64;
        let mut upfront_error_count = 0usize;
        let mut upfront_error_bytes = 0u64;
        let mut upfront_errors: Vec<String> = Vec::new();
        let mut verified_dest_paths: Vec<PathBuf> = Vec::new();

        for (path, media_type, file_sz, mtime) in &discovered {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            let file_sz = *file_sz;
            let mtime = *mtime;
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();

            let target_dir = compute_import_target_dir(
                &dst_root,
                &req.folder_structure,
                &album,
                media_type,
                mtime,
            );

            if !existing_in_dest_dirs.contains_key(&target_dir)
                && !dir_create_errors.contains_key(&target_dir)
            {
                match fs::create_dir_all(&target_dir) {
                    Ok(()) => {
                        let mut dir_files = HashMap::new();
                        if let Ok(rd) = fs::read_dir(&target_dir) {
                            for entry in rd.flatten() {
                                if let Ok(meta) = entry.metadata() {
                                    if meta.is_file() {
                                        let name_lower = entry
                                            .file_name()
                                            .to_string_lossy()
                                            .to_ascii_lowercase();
                                        dir_files.insert(
                                            name_lower,
                                            (entry.path(), meta.len(), meta.modified().ok()),
                                        );
                                    }
                                }
                            }
                        }
                        existing_in_dest_dirs.insert(target_dir.clone(), dir_files);
                    }
                    Err(e) => {
                        dir_create_errors.insert(target_dir.clone(), e.to_string());
                    }
                }
            }

            if let Some(dir_err) = dir_create_errors.get(&target_dir) {
                if upfront_errors.len() < 100 {
                    upfront_errors.push(format!("mkdir {:?}: {}", target_dir, dir_err));
                }
                upfront_error_count += 1;
                upfront_error_bytes = upfront_error_bytes.saturating_add(file_sz);
                continue;
            }

            // A. FIRST check destination folder for already-copied files (halted & restarted imports!)
            let name_lower = file_name.to_ascii_lowercase();
            let mut dest_file = target_dir.join(&file_name);
            if let Some(dir_map) = existing_in_dest_dirs.get(&target_dir) {
                if let Some((existing_path, existing_sz, existing_mt)) = dir_map.get(&name_lower) {
                    match classify_existing_dest_file(
                        path,
                        file_sz,
                        mtime,
                        existing_path,
                        *existing_sz,
                        *existing_mt,
                    ) {
                        DestFileState::AlreadyCopied => {
                            upfront_skipped_count += 1;
                            upfront_skipped_bytes = upfront_skipped_bytes.saturating_add(file_sz);
                            verified_dest_paths.push(existing_path.clone());
                            continue;
                        }
                        DestFileState::PartialInterruptedCopy => {
                            // Overwrite the incomplete/empty stub in place with the full file
                            dest_file = existing_path.clone();
                        }
                        DestFileState::DifferentPhotoCollide => {
                            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
                            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                            dest_file = target_dir.join(format!(
                                "{}_{}.{}",
                                stem,
                                &Uuid::new_v4().to_string()[..6],
                                ext
                            ));
                        }
                    }
                }
            }

            // B. SECOND check active library duplicates if `skip_duplicates` is enabled
            if req.skip_duplicates
                && is_card_file_in_library(
                    path,
                    &file_name,
                    file_sz,
                    &existing_stem_sizes,
                    &existing_hashes,
                )
            {
                upfront_skipped_count += 1;
                upfront_skipped_bytes = upfront_skipped_bytes.saturating_add(file_sz);
                continue;
            }

            // Reserve destination name in memory so two card subfolders with identical names never collide
            let reserved_name = dest_file
                .file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
                .unwrap_or(name_lower);
            if let Some(dir_map) = existing_in_dest_dirs.get_mut(&target_dir) {
                dir_map.insert(reserved_name, (dest_file.clone(), file_sz, mtime));
            }

            remaining_queue.push(PlannedCopyItem {
                src_path: path.clone(),
                dest_file,
                file_name,
                media_type: *media_type,
                file_sz,
                mtime,
            });
        }

        // 3. NATIVE OS KERNEL COPY PIPELINE (`CopyFileExW` on Windows) OVER REMAINING FILES ONLY:
        //    `copy_start` begins AFTER the up-front skip pass so live MB/s & ETA accurately reflect
        //    physical transfer rate on the remaining files!
        let initial_processed = upfront_skipped_count + upfront_error_count;
        let initial_effective_bytes = upfront_skipped_bytes.saturating_add(upfront_error_bytes);

        status.phase = "copying".to_string();
        status.processed_files = initial_processed;
        status.remaining_files = total_files.saturating_sub(initial_processed);
        status.skipped_duplicates = upfront_skipped_count;
        status.error_count = upfront_error_count;
        status.copied_bytes = initial_effective_bytes.min(total_bytes);
        status.errors = upfront_errors.clone();
        status.current_file = if remaining_queue.is_empty() {
            "All files already present in destination".to_string()
        } else if upfront_skipped_count > 0 {
            format!(
                "Skipped {} already-copied file(s) — copying {} remaining...",
                upfront_skipped_count,
                remaining_queue.len()
            )
        } else {
            "Starting high-speed OS copy...".to_string()
        };
        emit_status(&status);

        let copy_start = std::time::Instant::now();
        let last_emit_ms = AtomicU64::new(0);
        let processed_atomic = AtomicUsize::new(initial_processed);
        let copied_atomic = AtomicUsize::new(0);
        let skipped_atomic = AtomicUsize::new(upfront_skipped_count);
        let error_atomic = AtomicUsize::new(upfront_error_count);
        // `effective_bytes_atomic` tracks total bytes progressed (copied + skipped) for progress bar & ETA
        // `transferred_bytes_atomic` tracks actual bytes physically copied in this run for accurate MB/s speed!
        let effective_bytes_atomic = AtomicU64::new(initial_effective_bytes);
        let transferred_bytes_atomic = AtomicU64::new(0);

        struct CopyShared {
            recent_files: Vec<String>,
            errors: Vec<String>,
            copied_dest_paths: Vec<PathBuf>,
            current_file: String,
            current_dest_path: String,
            current_media_type: String,
            last_sample_time: std::time::Instant,
            last_sample_bytes: u64,
            ema_bps: f64,
        }

        let shared = Mutex::new(CopyShared {
            recent_files: Vec::new(),
            errors: upfront_errors,
            copied_dest_paths: verified_dest_paths,
            current_file: status.current_file.clone(),
            current_dest_path: String::new(),
            current_media_type: String::new(),
            last_sample_time: std::time::Instant::now(),
            last_sample_bytes: 0,
            ema_bps: 0.0,
        });

        let maybe_emit_live = |force: bool| {
            // Lock-free fast path: skip acquiring Mutex unless >=200ms elapsed or forced
            let elapsed_ms = copy_start.elapsed().as_millis() as u64;
            if !force && elapsed_ms.saturating_sub(last_emit_ms.load(Ordering::Relaxed)) < 200 {
                return;
            }
            last_emit_ms.store(elapsed_ms, Ordering::Relaxed);

            let Ok(mut sh) = shared.lock() else {
                return;
            };
            let now = std::time::Instant::now();

            let transferred = transferred_bytes_atomic.load(Ordering::Relaxed);
            let effective = effective_bytes_atomic.load(Ordering::Relaxed).min(total_bytes);
            let elapsed_secs_f = copy_start.elapsed().as_secs_f64();

            // Smooth moving-average transfer speed (EMA over >=250ms windows blended with overall avg)
            let sample_dt = now.duration_since(sh.last_sample_time).as_secs_f64();
            if sample_dt >= 0.25 {
                let delta_b = transferred.saturating_sub(sh.last_sample_bytes);
                let inst_bps = (delta_b as f64) / sample_dt;
                if sh.ema_bps <= 1.0 {
                    sh.ema_bps = inst_bps;
                } else {
                    sh.ema_bps = sh.ema_bps * 0.72 + inst_bps * 0.28;
                }
                sh.last_sample_time = now;
                sh.last_sample_bytes = transferred;
            }

            let overall_bps = if elapsed_secs_f > 0.15 && transferred > 0 {
                (transferred as f64) / elapsed_secs_f
            } else {
                0.0
            };
            let blended_bps = if sh.ema_bps > 1.0 && overall_bps > 1.0 {
                (sh.ema_bps * 0.65 + overall_bps * 0.35) as u64
            } else {
                overall_bps.max(sh.ema_bps) as u64
            };

            let remaining_bytes = total_bytes.saturating_sub(effective);
            let eta_seconds = if blended_bps >= 512 * 1024 && elapsed_secs_f >= 0.25 {
                Some(((remaining_bytes as f64) / (blended_bps as f64)).ceil() as u64)
            } else if remaining_bytes == 0 {
                Some(0)
            } else {
                None
            };

            let proc_cnt = processed_atomic.load(Ordering::Relaxed);
            let ev = ImportProgressEvent {
                job_id: jid.clone(),
                source_drive: req.source_drive.clone(),
                target_root_path: req.target_root_path.clone(),
                album_name: req.album_name.clone(),
                add_to_library: target_folder_id.is_some(),
                phase: "copying".to_string(),
                total_files,
                processed_files: proc_cnt,
                remaining_files: total_files.saturating_sub(proc_cnt),
                copied_count: copied_atomic.load(Ordering::Relaxed),
                skipped_duplicates: skipped_atomic.load(Ordering::Relaxed),
                geotagged_count: 0,
                error_count: error_atomic.load(Ordering::Relaxed),
                total_bytes,
                copied_bytes: effective,
                bytes_per_sec: blended_bps,
                eta_seconds,
                elapsed_seconds: elapsed_secs_f as u64,
                current_file: sh.current_file.clone(),
                current_dest_path: sh.current_dest_path.clone(),
                current_media_type: sh.current_media_type.clone(),
                recent_files: sh.recent_files.clone(),
                errors: sh.errors.clone(),
                started_at: started_at.clone(),
                done: false,
                cancelled: false,
            };
            drop(sh);
            emit_status(&ev);
        };

        for item in remaining_queue {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            if let Ok(mut sh) = shared.lock() {
                sh.current_file = item.file_name.clone();
                sh.current_dest_path = item.dest_file.to_string_lossy().to_string();
                sh.current_media_type = item.media_type.to_string();
            }
            maybe_emit_live(false);

            let before_effective = effective_bytes_atomic.load(Ordering::Relaxed);
            let mut progress_cb = || {
                maybe_emit_live(false);
            };
            let copy_res = os_copy_file_with_progress(
                &item.src_path,
                &item.dest_file,
                item.file_sz,
                item.mtime,
                &cancel_flag,
                &transferred_bytes_atomic,
                &effective_bytes_atomic,
                &mut progress_cb,
            );

            match copy_res {
                Ok(_) => {
                    copied_atomic.fetch_add(1, Ordering::Relaxed);
                    processed_atomic.fetch_add(1, Ordering::Relaxed);
                    if let Ok(mut sh) = shared.lock() {
                        sh.copied_dest_paths.push(item.dest_file);
                        sh.recent_files.insert(0, item.file_name);
                        if sh.recent_files.len() > 25 {
                            sh.recent_files.truncate(25);
                        }
                    }
                    maybe_emit_live(false);
                }
                Err(e) if e == "cancelled" => {
                    break;
                }
                Err(e) => {
                    let progressed = effective_bytes_atomic
                        .load(Ordering::Relaxed)
                        .saturating_sub(before_effective);
                    if item.file_sz > progressed {
                        effective_bytes_atomic
                            .fetch_add(item.file_sz - progressed, Ordering::Relaxed);
                    }
                    if let Ok(mut sh) = shared.lock() {
                        if sh.errors.len() < 100 {
                            sh.errors.push(format!("copy {}: {}", item.file_name, e));
                        }
                    }
                    error_atomic.fetch_add(1, Ordering::Relaxed);
                    processed_atomic.fetch_add(1, Ordering::Relaxed);
                    maybe_emit_live(false);
                }
            }
        }

        let was_cancelled = cancel_flag.load(Ordering::Relaxed);
        let final_elapsed = copy_start.elapsed().as_secs_f64();
        let final_transferred = transferred_bytes_atomic.load(Ordering::Relaxed);
        let final_bps = if final_elapsed > 0.05 && final_transferred > 0 {
            ((final_transferred as f64) / final_elapsed) as u64
        } else {
            0
        };
        let (recent_files, errors, copied_dest_paths) = {
            let mut sh = shared.lock().unwrap();
            (
                std::mem::take(&mut sh.recent_files),
                std::mem::take(&mut sh.errors),
                std::mem::take(&mut sh.copied_dest_paths),
            )
        };
        let final_processed = processed_atomic.load(Ordering::Relaxed);
        let final_copied = copied_atomic.load(Ordering::Relaxed);
        let final_skipped = skipped_atomic.load(Ordering::Relaxed);
        let final_errors = error_atomic.load(Ordering::Relaxed);
        let mut geotagged_count = 0usize;

        // 4. Deferred Post-Copy Indexing on the fast destination drive!
        //    Runs even when `final_copied == 0 && final_skipped > 0` so resumed imports whose
        //    previous run was halted before indexing still get indexed into the library!
        if !was_cancelled && (final_copied > 0 || final_skipped > 0) {
            if let Some(ref fid) = target_folder_id {
                let indexing_ev = ImportProgressEvent {
                    job_id: jid.clone(),
                    source_drive: req.source_drive.clone(),
                    target_root_path: req.target_root_path.clone(),
                    album_name: req.album_name.clone(),
                    add_to_library: true,
                    phase: "indexing".to_string(),
                    total_files,
                    processed_files: final_processed,
                    remaining_files: 0,
                    copied_count: final_copied,
                    skipped_duplicates: final_skipped,
                    geotagged_count: 0,
                    error_count: final_errors,
                    total_bytes,
                    copied_bytes: total_bytes,
                    bytes_per_sec: final_bps,
                    eta_seconds: Some(0),
                    elapsed_seconds: final_elapsed as u64,
                    current_file: "Card copy complete (safe to eject) — indexing photos on destination drive...".to_string(),
                    current_dest_path: req.target_root_path.clone(),
                    current_media_type: String::new(),
                    recent_files: recent_files.clone(),
                    errors: errors.clone(),
                    started_at: started_at.clone(),
                    done: false,
                    cancelled: false,
                };
                emit_status(&indexing_ev);

                let scan_cancel = Arc::new(AtomicBool::new(false));
                let app_scan = app_bg.clone();
                let app_thumbs = app_bg.clone();
                let _ = db.scan_folder_with_progress(
                    fid,
                    scan_cancel,
                    |progress| {
                        let _ = app_scan.emit("library://scan-progress", progress);
                    },
                    |asset_ids| {
                        let _ = app_thumbs.emit("library://thumbs-updated", asset_ids);
                    },
                );

                // Apply optional OpenStreetMap fallback GPS in one fast atomic transaction for photos lacking EXIF GPS
                if let Some((lat, lon, ref place)) = fallback_loc {
                    if let Ok(mut conn) = db.conn.lock() {
                        if let Ok(tx) = conn.transaction() {
                            if let Ok(mut stmt) = tx.prepare_cached(
                                "UPDATE assets
                                 SET location_lat = ?1, location_lon = ?2, location_source = 'user', location_place_name = ?3
                                 WHERE file_path = ?4 AND location_lat IS NULL AND location_lon IS NULL",
                            ) {
                                for p in &copied_dest_paths {
                                    let p_str = p.to_string_lossy().to_string();
                                    if let Ok(changed) = stmt.execute(params![lat, lon, place, p_str]) {
                                        geotagged_count += changed;
                                    }
                                }
                            }
                            let _ = tx.commit();
                        }
                    }
                }

                let _ = app_bg.emit(
                    "library://fs-delta",
                    FsDeltaEvent {
                        event_type: "added".to_string(),
                        folder_id: fid.clone(),
                        paths: Vec::new(),
                    },
                );
            }
        }

        let final_ev = ImportProgressEvent {
            job_id: jid,
            source_drive: req.source_drive,
            target_root_path: req.target_root_path,
            album_name: req.album_name,
            add_to_library: target_folder_id.is_some(),
            phase: if was_cancelled {
                "cancelled".to_string()
            } else {
                "done".to_string()
            },
            total_files,
            processed_files: final_processed,
            remaining_files: if was_cancelled {
                total_files.saturating_sub(final_processed)
            } else {
                0
            },
            copied_count: final_copied,
            skipped_duplicates: final_skipped,
            geotagged_count,
            error_count: final_errors,
            total_bytes,
            copied_bytes: if was_cancelled {
                effective_bytes_atomic.load(Ordering::Relaxed).min(total_bytes)
            } else {
                total_bytes
            },
            bytes_per_sec: final_bps,
            eta_seconds: Some(0),
            elapsed_seconds: copy_start.elapsed().as_secs(),
            current_file: if was_cancelled {
                "Copy cancelled".to_string()
            } else {
                "Copy complete".to_string()
            },
            current_dest_path: String::new(),
            current_media_type: String::new(),
            recent_files,
            errors,
            started_at,
            done: true,
            cancelled: was_cancelled,
        };
        emit_status(&final_ev);
    });

    Ok(status_clone_for_return(&state.active_import_status, job_id))
}

fn status_clone_for_return(
    store: &Arc<Mutex<Option<ImportProgressEvent>>>,
    fallback_id: String,
) -> ImportProgressEvent {
    if let Ok(g) = store.lock() {
        if let Some(ref ev) = *g {
            return ev.clone();
        }
    }
    ImportProgressEvent {
        job_id: fallback_id,
        source_drive: String::new(),
        target_root_path: String::new(),
        album_name: None,
        add_to_library: true,
        phase: "scanning".to_string(),
        total_files: 0,
        processed_files: 0,
        remaining_files: 0,
        copied_count: 0,
        skipped_duplicates: 0,
        geotagged_count: 0,
        error_count: 0,
        total_bytes: 0,
        copied_bytes: 0,
        bytes_per_sec: 0,
        eta_seconds: None,
        elapsed_seconds: 0,
        current_file: String::new(),
        current_dest_path: String::new(),
        current_media_type: String::new(),
        recent_files: Vec::new(),
        errors: Vec::new(),
        started_at: Utc::now().to_rfc3339(),
        done: false,
        cancelled: false,
    }
}

#[tauri::command]
pub fn imports_cancel(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    if let Ok(mut map) = state.import_cancellations.lock() {
        if let Some(flag) = map.remove(&job_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn imports_get_status(
    state: State<'_, AppState>,
) -> Result<Option<ImportProgressEvent>, String> {
    let guard = state
        .active_import_status
        .lock()
        .map_err(|e| e.to_string())?;
    Ok(guard.clone())
}

/// F1 + F16: Recursive media import with conditional RAW/JPEG/Video subfolders & optional OpenStreetMap fallback location.
#[tauri::command]
pub fn imports_run(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ImportRequest,
) -> Result<ImportResult, String> {
    let src = Path::new(&req.source_drive);
    let dst_root = Path::new(&req.target_root_path);
    if !src.exists() {
        return Err(format!("Source path does not exist: {}", req.source_drive));
    }
    fs::create_dir_all(dst_root).map_err(|e| e.to_string())?;

    // Collect existing hashes if skip_duplicates is enabled
    let existing_hashes: std::collections::HashSet<String> = if req.skip_duplicates {
        let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT sha256_hash FROM assets WHERE sha256_hash != '' AND is_trashed = 0")
            .map_err(|e| e.to_string())?;
        let collected = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        collected
    } else {
        Default::default()
    };

    let mut imported_count = 0usize;
    let mut skipped_duplicates = 0usize;
    let mut geotagged_count = 0usize;
    let mut errors = Vec::new();

    // Pause live folder watcher events during synchronous import as well
    let _watcher_pause = state.watcher.pause_guard();

    // Register destination folder only if already in library or add_to_library is true
    let target_folder_id: Option<String> =
        if let Some(existing) = state.db.find_covering_folder(&req.target_root_path)? {
            Some(existing.id)
        } else if req.add_to_library {
            let folder = state.db.add_folder(&req.target_root_path, true, true, false)?;
            let _ = state.watcher.watch_folder(
                app,
                Arc::clone(&state.db),
                folder.id.clone(),
                folder.root_path.clone(),
                true,
            );
            Some(folder.id)
        } else {
            None
        };

    let fallback_loc = match (req.fallback_lat, req.fallback_lon) {
        (Some(lat), Some(lon)) => Some((lat, lon, req.fallback_place_name.clone())),
        _ => None,
    };

    for entry in WalkDir::new(src).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        if !path.is_file() || should_skip_walk_path(path) {
            continue;
        }
        let Some((media_type, mime_type)) = media::classify_media(path) else {
            continue;
        };

        let type_bucket = match media_type {
            "raw" => "RAW",
            "video" => "Video",
            _ => "JPEG",
        };
        if !req.media_types.is_empty()
            && !req
                .media_types
                .iter()
                .any(|m| m.eq_ignore_ascii_case(media_type) || (m == "jpeg" && media_type == "image"))
        {
            continue;
        }

        if req.skip_duplicates {
            if let Ok(hash) = media::compute_fast_fingerprint(path) {
                if existing_hashes.contains(&hash) {
                    skipped_duplicates += 1;
                    continue;
                }
            }
        }

        // Determine capture date for folder naming
        let (exif_opt, captured_at, _, _, _) = if media_type != "video" {
            media::parse_exif(path)
        } else {
            (None, None, 1, 0, 0)
        };
        let dt = captured_at
            .as_deref()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or_else(Utc::now);

        let y = dt.format("%Y").to_string();
        let m = dt.format("%m").to_string();
        let d = dt.format("%d").to_string();
        let album = sanitize_album_name(req.album_name.as_deref().unwrap_or("Imported"));

        let date_dir = match req.folder_structure.as_str() {
            "album/YYYYMMDD" => dst_root.join(&album).join(format!("{}{}{}", y, m, d)),
            "album/YYYY/MM/DD" => dst_root.join(&album).join(&y).join(&m).join(&d),
            _ => dst_root.join(&y).join(&m).join(&d),
        };

        // Lazy (conditional) RAW/, JPEG/, Video/ subfolder creation: only created when file exists!
        let target_dir = date_dir.join(type_bucket);
        if let Err(e) = fs::create_dir_all(&target_dir) {
            errors.push(format!("mkdir {:?}: {}", target_dir, e));
            continue;
        }

        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file");
        let mut dest_file = target_dir.join(file_name);
        if dest_file.exists() {
            let src_sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if is_exact_same_file(path, &dest_file, src_sz) {
                skipped_duplicates += 1;
                continue;
            }
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            dest_file = target_dir.join(format!(
                "{}_{}.{}",
                stem,
                &Uuid::new_v4().to_string()[..6],
                ext
            ));
        }

        if let Err(e) = fs::copy(path, &dest_file) {
            errors.push(format!("copy {:?}: {}", path, e));
            continue;
        }

        let had_exif_gps = exif_opt
            .as_ref()
            .map(|e| e.gps_lat.is_some() && e.gps_lon.is_some())
            .unwrap_or(false);
        if !had_exif_gps && fallback_loc.is_some() {
            geotagged_count += 1;
        }

        if let Some(ref fid) = target_folder_id {
            if let Err(e) = state.db.index_single_file(
                fid,
                &dest_file,
                media_type,
                mime_type,
                fallback_loc.clone(),
            ) {
                errors.push(e);
            } else {
                imported_count += 1;
            }
        } else {
            imported_count += 1;
        }
    }

    if target_folder_id.is_some() {
        let _ = state.db.recompute_burst_groups(2000, 30_000, 50);
    }

    Ok(ImportResult {
        imported_count,
        skipped_duplicates,
        geotagged_count,
        target_folder: req.target_root_path,
        errors,
    })
}

/// F7: Quality-preserving asynchronous Resize & Export applying F18 non-destructive edits,
/// selectable resampling (Lanczos-3 / Catmull-Rom / Mitchell / Area), target file-size compression,
/// subtle sharpening, EXIF/ICC/XMP metadata preservation (with optional GPS-only strip), watermarks,
/// on-the-fly subfolder creation, and clean conflict handling.
#[tauri::command]
pub async fn assets_export_resize(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ExportResizeRequest,
) -> Result<ExportResizeResult, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let base_dest = PathBuf::from(&req.destination_dir);
        let dest = match req.new_subfolder_name.as_deref().map(str::trim) {
            Some(sub) if !sub.is_empty() => base_dest.join(sub.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_")),
            _ => base_dest,
        };
        fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

        let resampling = req.resampling_method.as_deref().unwrap_or("lanczos3");
        let conflict_policy = req.conflict_policy.as_deref().unwrap_or("rename");
        let sharpen = req.output_sharpening.unwrap_or(false);
        let wm_pos = req.watermark_position.as_deref().unwrap_or("bottom_right");
        let wm_opacity = req.watermark_opacity.unwrap_or(0.45);
        let total = req.asset_ids.len();

        let mut exported_count = 0usize;
        let mut output_files = Vec::new();
        let mut errors = Vec::new();

        for (idx, asset_id) in req.asset_ids.iter().enumerate() {
            let row: Result<(String, String, String, i32, Option<String>), _> = {
                let conn = db.conn.lock().map_err(|e| e.to_string())?;
                conn.query_row(
                    "SELECT a.file_path, a.file_name, a.media_type, a.orientation, ed.edit_json
                     FROM assets a LEFT JOIN asset_edits ed ON ed.asset_id = a.id
                     WHERE a.id = ?1",
                    params![asset_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
            };

            let Ok((fp, fname, mtype, orient, edit_json)) = row else {
                errors.push(format!("Asset not found: {}", asset_id));
                continue;
            };
            if mtype == "video" {
                continue;
            }

            let _ = app.emit(
                "library://export-progress",
                ExportProgressEvent {
                    completed: idx,
                    total,
                    current_file: fname.clone(),
                    done: false,
                },
            );

            let (raw_img, _) = match media::decode_image_with_raw_fallback(Path::new(&fp), &mtype) {
                Ok(v) => v,
                Err(e) => {
                    errors.push(format!("{}: {}", fname, e));
                    continue;
                }
            };
            let mut img = media::apply_orientation(raw_img, orient);
            if let Some(ej) = edit_json {
                if let Ok(ed) = serde_json::from_str::<AssetEdit>(&ej) {
                    img = media::apply_non_destructive_edits(img, &ed);
                }
            }

            let (w, h) = (img.width(), img.height());
            let (target_w, target_h) = if let (Some(mw), Some(mh)) = (req.max_width, req.max_height) {
                let scale_w = mw as f64 / w.max(1) as f64;
                let scale_h = mh as f64 / h.max(1) as f64;
                let mut scale = scale_w.min(scale_h);
                if req.prevent_upscale && scale > 1.0 {
                    scale = 1.0;
                }
                (
                    ((w as f64 * scale).round() as u32).max(1),
                    ((h as f64 * scale).round() as u32).max(1),
                )
            } else if let Some(max_e) = req.max_longest_edge.filter(|&v| v > 0) {
                let cur_max = w.max(h).max(1);
                let mut scale = max_e as f64 / cur_max as f64;
                if req.prevent_upscale && scale > 1.0 {
                    scale = 1.0;
                }
                (
                    ((w as f64 * scale).round() as u32).max(1),
                    ((h as f64 * scale).round() as u32).max(1),
                )
            } else if let Some(pct) = req.scale_percent.filter(|&v| v > 0.0) {
                let mut scale = pct / 100.0;
                if req.prevent_upscale && scale > 1.0 {
                    scale = 1.0;
                }
                (
                    ((w as f64 * scale).round() as u32).max(1),
                    ((h as f64 * scale).round() as u32).max(1),
                )
            } else {
                (w, h)
            };

            if target_w != w || target_h != h {
                img = media::resize_with_method(&img, target_w, target_h, resampling);
                if sharpen {
                    img = img.unsharpen(0.8, 2);
                }
            }

            if let Some(ref wm) = req.watermark_text {
                if !wm.trim().is_empty() {
                    img = media::apply_text_watermark(img, wm, wm_pos, wm_opacity);
                }
            }
            if let Some(ref logo_path) = req.watermark_image_path {
                let trimmed_logo = logo_path.trim();
                if !trimmed_logo.is_empty() {
                    img = media::apply_image_watermark(img, Path::new(trimmed_logo), wm_pos, wm_opacity);
                }
            }

            let stem = Path::new(&fname)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("photo");
            let suffix = req.filename_suffix.as_deref().unwrap_or("");
            let ext = match req.format.as_str() {
                "png" => "png",
                "webp" => "webp",
                "tiff" | "tif" => "tiff",
                _ => "jpg",
            };

            let mut out_path = dest.join(format!("{}{}.{}", stem, suffix, ext));
            if out_path.exists() {
                match conflict_policy {
                    "skip" => continue,
                    "overwrite" => {}
                    _ => {
                        let mut n = 1usize;
                        while out_path.exists() && n < 10_000 {
                            out_path = dest.join(format!("{}{}_{}.{}", stem, suffix, n, ext));
                            n += 1;
                        }
                    }
                }
            }

            let save_res = match ext {
                "jpg" => media::encode_jpeg_with_target_kb(&img, req.quality, req.target_max_kb)
                    .map(|bytes| {
                        if req.preserve_exif {
                            media::preserve_jpeg_metadata(Path::new(&fp), bytes, req.strip_gps_only)
                        } else {
                            bytes
                        }
                    })
                    .and_then(|bytes| fs::write(&out_path, bytes).map_err(|e| e.to_string())),
                "png" => img.save_with_format(&out_path, ImageFormat::Png).map_err(|e| e.to_string()),
                "webp" => img.save_with_format(&out_path, ImageFormat::WebP).map_err(|e| e.to_string()),
                "tiff" => img.save_with_format(&out_path, ImageFormat::Tiff).map_err(|e| e.to_string()),
                _ => img.save_with_format(&out_path, ImageFormat::Jpeg).map_err(|e| e.to_string()),
            };

            if let Err(e) = save_res {
                errors.push(format!("Save {:?}: {}", out_path, e));
                continue;
            }
            output_files.push(out_path.to_string_lossy().to_string());
            exported_count += 1;
        }

        let _ = app.emit(
            "library://export-progress",
            ExportProgressEvent {
                completed: total,
                total,
                current_file: String::new(),
                done: true,
            },
        );

        Ok(ExportResizeResult {
            exported_count,
            destination_dir: dest.to_string_lossy().to_string(),
            output_files,
            errors,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Open any folder directly in the native OS file manager (used for F7 "Open Destination Folder").
#[tauri::command]
pub fn folder_open_in_explorer(folder_path: String) -> Result<(), String> {
    let p = Path::new(&folder_path);
    if !p.exists() {
        return Err(format!("Folder does not exist: {}", folder_path));
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&folder_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// F14 / F19 / F16: Batch update culling, canonical quality tier (protecting user overrides), or location.
/// Runs inside a single SQLite transaction so geotagging hundreds/thousands of selected photos completes in <10ms.
#[tauri::command]
pub fn assets_batch_update(
    state: State<'_, AppState>,
    asset_ids: Vec<String>,
    is_favorite: Option<bool>,
    rating: Option<i32>,
    flag: Option<String>,
    color_label: Option<String>,
    quality_tier: Option<String>,
    location_lat: Option<f64>,
    location_lon: Option<f64>,
    location_place_name: Option<String>,
    clear_location: Option<bool>,
) -> Result<usize, String> {
    let mut conn = state.db.conn.lock().map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut updated = 0usize;
    for id in &asset_ids {
        if let Some(fav) = is_favorite {
            tx.execute(
                "UPDATE assets SET is_favorite = ?1 WHERE id = ?2",
                params![fav as i32, id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(r) = rating {
            tx.execute(
                "UPDATE assets SET rating = ?1 WHERE id = ?2",
                params![r.clamp(0, 5), id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(ref f) = flag {
            tx.execute("UPDATE assets SET flag = ?1 WHERE id = ?2", params![f, id])
                .map_err(|e| e.to_string())?;
        }
        if let Some(ref cl) = color_label {
            tx.execute(
                "UPDATE assets SET color_label = ?1 WHERE id = ?2",
                params![cl, id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(ref qt) = quality_tier {
            tx.execute(
                "UPDATE assets SET quality_tier = ?1, quality_source = 'user' WHERE id = ?2",
                params![qt, id],
            )
            .map_err(|e| e.to_string())?;
        }
        if clear_location.unwrap_or(false) {
            tx.execute(
                "UPDATE assets SET location_lat = NULL, location_lon = NULL, location_source = NULL, location_place_name = NULL WHERE id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        } else if let (Some(lat), Some(lon)) = (location_lat, location_lon) {
            tx.execute(
                "UPDATE assets SET location_lat = ?1, location_lon = ?2, location_source = 'user', location_place_name = ?3 WHERE id = ?4",
                params![lat, lon, location_place_name.as_deref(), id],
            )
            .map_err(|e| e.to_string())?;
            // Allow passive species detection to refine family-level/unscanned bird & animal tags using the new geography
            let _ = tx.execute(
                "UPDATE assets
                 SET species_scanned = 0
                 WHERE id = ?1
                   AND subject_category IN ('birds', 'animals')
                   AND COALESCE(species_source, '') != 'user'
                   AND COALESCE(species_level, '') != 'species'",
                params![id],
            );
        }
        updated += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(updated)
}

/// F18: Save non-destructive quick edits.
#[tauri::command]
pub fn assets_save_edit(
    state: State<'_, AppState>,
    asset_id: String,
    edit: AssetEdit,
) -> Result<(), String> {
    let json = serde_json::to_string(&edit).map_err(|e| e.to_string())?;
    let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO asset_edits (asset_id, edit_json, updated_at) VALUES (?1, ?2, ?3)",
        params![asset_id, json, Utc::now().to_rfc3339()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// F22: Non-destructive EXIF date/timezone shifting.
#[tauri::command]
pub fn assets_shift_date(
    state: State<'_, AppState>,
    asset_ids: Vec<String>,
    offset_seconds: i64,
) -> Result<usize, String> {
    let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
    let mut updated = 0usize;
    for id in &asset_ids {
        let eff: Option<String> = conn
            .query_row(
                "SELECT COALESCE(effective_date_override, effective_date) FROM assets WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .ok();
        if let Some(ts) = eff {
            if let Ok(dt) = DateTime::parse_from_rfc3339(&ts) {
                let shifted = (dt.with_timezone(&Utc) + Duration::seconds(offset_seconds)).to_rfc3339();
                let _ = conn.execute(
                    "UPDATE assets SET effective_date_override = ?1, effective_date_source = 'user_shift' WHERE id = ?2",
                    params![shifted, id],
                );
                updated += 1;
            }
        }
    }
    Ok(updated)
}

/// F23 Step 1: Mandatory Deletion Preview before user approves any deletion.
#[tauri::command]
pub fn assets_trash_preview(
    state: State<'_, AppState>,
    asset_ids: Vec<String>,
) -> Result<TrashPreview, String> {
    let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
    let mut total_bytes = 0i64;
    let mut sample_names = Vec::new();
    let mut q_counts: HashMap<String, i64> = HashMap::new();

    for id in &asset_ids {
        if let Ok((name, sz, qt)) = conn.query_row(
            "SELECT file_name, file_size_bytes, quality_tier FROM assets WHERE id = ?1 AND is_trashed = 0",
            params![id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)),
        ) {
            total_bytes += sz;
            if sample_names.len() < 6 {
                sample_names.push(name);
            }
            *q_counts.entry(qt).or_insert(0) += 1;
        }
    }

    Ok(TrashPreview {
        total_files: asset_ids.len(),
        asset_ids,
        total_bytes,
        destination_kind: "in_app_trash_or_recycle_bin".to_string(),
        sample_names,
        quality_breakdown: serde_json::to_value(q_counts).unwrap_or_default(),
    })
}

/// F23 Step 2: Execute deletion ONLY when `confirmed_by_user == true`.
/// Uses In-App Trash staging so files on NAS/USB/local drives can always be restored cleanly.
#[tauri::command]
pub fn assets_trash_execute(
    state: State<'_, AppState>,
    req: TrashExecuteRequest,
) -> Result<TrashExecuteResult, String> {
    if !req.confirmed_by_user {
        return Err("Deletion blocked: explicit user approval is required.".to_string());
    }
    let _watcher_pause = state.watcher.pause_guard();

    let mut trashed_count = 0usize;
    let mut reclaimed_bytes = 0i64;
    let mut used_in_app_trash = 0usize;
    let mut used_os_recycle_bin = 0usize;
    let mut deleted_asset_ids: Vec<String> = Vec::new();

    for id in &req.asset_ids {
        let row: Result<(String, String, i64), _> = {
            let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, file_name, file_size_bytes FROM assets WHERE id = ?1 AND is_trashed = 0",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
        };

        let Ok((fp, fname, sz)) = row else {
            continue;
        };
        let src = Path::new(&fp);
        if !src.exists() {
            // File was already removed from disk: prune its stale row from the index cleanly
            deleted_asset_ids.push(id.clone());
            trashed_count += 1;
            continue;
        }

        // Move to In-App Trash staging directory first for guaranteed Undo across local/USB/NAS
        let staged_path = state.db.trash_dir.join(format!("{}_{}", id, fname));
        let moved_to_in_app = fs::rename(src, &staged_path)
            .or_else(|_| fs::copy(src, &staged_path).and_then(|_| fs::remove_file(src)))
            .is_ok();

        if moved_to_in_app {
            used_in_app_trash += 1;
            let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
            let _ = conn.execute(
                "UPDATE assets SET is_trashed = 1, trashed_from_path = ?1, file_path = ?2, trashed_at = ?3 WHERE id = ?4",
                params![
                    fp,
                    staged_path.to_string_lossy().to_string(),
                    Utc::now().to_rfc3339(),
                    id
                ],
            );
            trashed_count += 1;
            reclaimed_bytes += sz;
        } else if trash::delete(src).is_ok() {
            used_os_recycle_bin += 1;
            deleted_asset_ids.push(id.clone());
            trashed_count += 1;
            reclaimed_bytes += sz;
        }
    }

    if !deleted_asset_ids.is_empty() {
        let _ = state.db.delete_assets_cleanup(&deleted_asset_ids);
    }

    Ok(TrashExecuteResult {
        trashed_count,
        reclaimed_bytes,
        used_in_app_trash,
        used_os_recycle_bin,
    })
}

/// F23: Restore items from In-App Trash back to their original paths.
#[tauri::command]
pub fn trash_restore(state: State<'_, AppState>, asset_ids: Vec<String>) -> Result<usize, String> {
    let _watcher_pause = state.watcher.pause_guard();
    let mut restored = 0usize;
    for id in &asset_ids {
        let row: Result<(String, Option<String>), _> = {
            let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, trashed_from_path FROM assets WHERE id = ?1 AND is_trashed = 1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
        };
        if let Ok((staged, Some(orig))) = row {
            let dst = Path::new(&orig);
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let ok = fs::rename(&staged, dst)
                .or_else(|_| fs::copy(&staged, dst).and_then(|_| fs::remove_file(&staged)))
                .is_ok();
            if ok {
                let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
                let _ = conn.execute(
                    "UPDATE assets SET is_trashed = 0, file_path = ?1, trashed_from_path = NULL, trashed_at = NULL WHERE id = ?2",
                    params![orig, id],
                );
                restored += 1;
            }
        }
    }
    Ok(restored)
}

/// F23: Permanently empty In-App Trash (requires explicit secondary user approval).
#[tauri::command]
pub fn trash_empty(state: State<'_, AppState>, confirmed_by_user: bool) -> Result<usize, String> {
    if !confirmed_by_user {
        return Err("Permanent purge blocked: explicit user approval required.".to_string());
    }
    let rows: Vec<(String, String)> = {
        let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, file_path FROM assets WHERE is_trashed = 1")
            .map_err(|e| e.to_string())?;
        let collected = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        collected
    };

    let mut purged_ids = Vec::with_capacity(rows.len());
    for (id, fp) in rows {
        let _ = fs::remove_file(&fp);
        purged_ids.push(id);
    }
    let purged = state.db.delete_assets_cleanup(&purged_ids)?;
    Ok(purged)
}

/// F15: Reveal photo in native OS file manager (Windows Explorer /select, macOS Finder -R, Linux xdg-open).
#[tauri::command]
pub fn assets_reveal(state: State<'_, AppState>, asset_id: String) -> Result<(), String> {
    let file_path: String = {
        let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT file_path FROM assets WHERE id = ?1",
            params![asset_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?
    };

    if !Path::new(&file_path).exists() {
        return Err(format!("File is offline or missing: {}", file_path));
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .args(["/select,", &file_path])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &file_path])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(parent) = Path::new(&file_path).parent() {
            Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// F15: Copy selected photos into a new folder without modifying originals.
#[tauri::command]
pub fn assets_copy_to_folder(
    state: State<'_, AppState>,
    asset_ids: Vec<String>,
    parent_dir: String,
    new_folder_name: Option<String>,
) -> Result<String, String> {
    let target = match new_folder_name {
        Some(ref name) if !name.trim().is_empty() => Path::new(&parent_dir).join(name.trim()),
        _ => PathBuf::from(&parent_dir),
    };
    fs::create_dir_all(&target).map_err(|e| e.to_string())?;

    for id in &asset_ids {
        let row: Result<(String, String), _> = {
            let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, file_name FROM assets WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
        };
        if let Ok((fp, fname)) = row {
            let dst = target.join(fname);
            let _ = fs::copy(&fp, &dst);
        }
    }
    Ok(target.to_string_lossy().to_string())
}

/// F8: Library Statistics Dashboard.
#[tauri::command]
pub fn stats_get(state: State<'_, AppState>) -> Result<LibraryStats, String> {
    let (total_assets, total_bytes, raw_count, jpeg_count, video_count, by_camera, by_lens, by_year, by_quality) = {
        let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
        let (total_assets, total_bytes, raw_count, jpeg_count, video_count): (i64, i64, i64, i64, i64) =
            conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(file_size_bytes), 0),
                        SUM(CASE WHEN media_type = 'raw' THEN 1 ELSE 0 END),
                        SUM(CASE WHEN media_type IN ('jpeg', 'image') THEN 1 ELSE 0 END),
                        SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END)
                 FROM assets WHERE is_trashed = 0",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|e| e.to_string())?;

        let mut cam_stmt = conn
            .prepare(
                "SELECT COALESCE(e.camera_model, 'Unknown Camera'), COUNT(*), COALESCE(SUM(a.file_size_bytes), 0)
                 FROM assets a LEFT JOIN asset_exif e ON e.asset_id = a.id
                 WHERE a.is_trashed = 0 GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
            )
            .map_err(|e| e.to_string())?;
        let by_camera: Vec<StatBucket> = cam_stmt
            .query_map([], |r| {
                Ok(StatBucket {
                    label: r.get(0)?,
                    count: r.get(1)?,
                    bytes: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();

        let mut lens_stmt = conn
            .prepare(
                "SELECT COALESCE(e.lens_model, 'Unknown Lens'), COUNT(*), COALESCE(SUM(a.file_size_bytes), 0)
                 FROM assets a LEFT JOIN asset_exif e ON e.asset_id = a.id
                 WHERE a.is_trashed = 0 GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
            )
            .map_err(|e| e.to_string())?;
        let by_lens: Vec<StatBucket> = lens_stmt
            .query_map([], |r| {
                Ok(StatBucket {
                    label: r.get(0)?,
                    count: r.get(1)?,
                    bytes: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();

        let mut year_stmt = conn
            .prepare(
                "SELECT substr(COALESCE(effective_date_override, effective_date), 1, 4), COUNT(*), COALESCE(SUM(file_size_bytes), 0)
                 FROM assets WHERE is_trashed = 0 GROUP BY 1 ORDER BY 1 DESC",
            )
            .map_err(|e| e.to_string())?;
        let by_year: Vec<StatBucket> = year_stmt
            .query_map([], |r| {
                Ok(StatBucket {
                    label: r.get(0)?,
                    count: r.get(1)?,
                    bytes: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();

        let mut q_stmt = conn
            .prepare(
                "SELECT quality_tier, COUNT(*), COALESCE(SUM(file_size_bytes), 0)
                 FROM assets WHERE is_trashed = 0 GROUP BY 1",
            )
            .map_err(|e| e.to_string())?;
        let by_quality: Vec<StatBucket> = q_stmt
            .query_map([], |r| {
                Ok(StatBucket {
                    label: r.get(0)?,
                    count: r.get(1)?,
                    bytes: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();

        (total_assets, total_bytes, raw_count, jpeg_count, video_count, by_camera, by_lens, by_year, by_quality)
    };

    let cache_bytes = state.db.get_cache_size_bytes();

    Ok(LibraryStats {
        total_assets,
        total_bytes,
        raw_count,
        jpeg_count,
        video_count,
        duplicate_groups: 0,
        reclaimable_duplicate_bytes: 0,
        by_camera,
        by_lens,
        by_year,
        by_quality,
        cache_bytes,
        cache_limit_bytes: 10 * 1024 * 1024 * 1024,
    })
}

#[cfg(target_os = "windows")]
mod win32_storage {
    use super::*;
    use std::collections::HashSet;
    use std::os::windows::ffi::OsStrExt;

    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
        fn GetVolumeInformationW(
            lpRootPathName: *const u16,
            lpVolumeNameBuffer: *mut u16,
            nVolumeNameSize: u32,
            lpVolumeSerialNumber: *mut u32,
            lpMaximumComponentLength: *mut u32,
            lpFileSystemFlags: *mut u32,
            lpFileSystemNameBuffer: *mut u16,
            nFileSystemNameSize: u32,
        ) -> i32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn extract_drive_root(path_str: &str) -> Option<String> {
        let trimmed = path_str.trim();
        let trimmed = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
        let bytes = trimmed.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return Some(format!("{}:\\", (bytes[0] as char).to_ascii_uppercase()));
        }
        if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
            let norm = trimmed.replace('/', "\\");
            let rest = norm.trim_start_matches('\\');
            let mut parts = rest.split('\\').filter(|p| !p.is_empty());
            if let (Some(server), Some(share)) = (parts.next(), parts.next()) {
                return Some(format!("\\\\{}\\{}\\", server, share));
            }
        }
        None
    }

    fn query_disk_space(root: &str) -> Option<(u64, u64)> {
        let wide = to_wide_null(root);
        let mut avail: u64 = 0;
        let mut total: u64 = 0;
        let mut total_free: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut total_free)
        };
        if ok != 0 && total > 0 {
            Some((total, avail.min(total)))
        } else {
            None
        }
    }

    fn query_volume_label(root: &str) -> Option<String> {
        let wide = to_wide_null(root);
        let mut vol_buf = [0u16; 260];
        let mut fs_buf = [0u16; 64];
        let mut serial: u32 = 0;
        let mut max_comp: u32 = 0;
        let mut flags: u32 = 0;
        let ok = unsafe {
            GetVolumeInformationW(
                wide.as_ptr(),
                vol_buf.as_mut_ptr(),
                vol_buf.len() as u32,
                &mut serial,
                &mut max_comp,
                &mut flags,
                fs_buf.as_mut_ptr(),
                fs_buf.len() as u32,
            )
        };
        if ok == 0 {
            return None;
        }
        let end = vol_buf.iter().position(|&c| c == 0).unwrap_or(vol_buf.len());
        let name = String::from_utf16_lossy(&vol_buf[..end]).trim().to_string();
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    pub fn collect_system_storage(
        folders: &[LibraryFolder],
        data_dir: &Path,
    ) -> SystemStorageInfo {
        let mut library_by_root: HashMap<String, Vec<String>> = HashMap::new();
        let mut unc_roots: Vec<String> = Vec::new();
        let mut seen_unc: HashSet<String> = HashSet::new();

        for f in folders {
            if let Some(root) = extract_drive_root(&f.root_path) {
                let key = root.to_ascii_lowercase();
                library_by_root.entry(key.clone()).or_default().push(f.name.clone());
                if root.starts_with("\\\\") && seen_unc.insert(key) {
                    unc_roots.push(root);
                }
            }
        }

        let data_root_key = extract_drive_root(&data_dir.to_string_lossy())
            .map(|r| r.to_ascii_lowercase());

        let mut drives: Vec<DriveStorageInfo> = Vec::new();
        let mask = unsafe { GetLogicalDrives() };
        for bit in 0..26u32 {
            if (mask & (1 << bit)) == 0 {
                continue;
            }
            let letter = (b'A' + bit as u8) as char;
            let root = format!("{}:\\", letter);
            let key = root.to_ascii_lowercase();
            let lib_folders = library_by_root.get(&key).cloned().unwrap_or_default();
            let is_lib = !lib_folders.is_empty();
            let is_data_drive = data_root_key.as_deref() == Some(key.as_str());

            // Skip legacy floppy drive letters unless explicitly used by library/data
            if matches!(letter, 'A' | 'B') && !is_lib && !is_data_drive {
                continue;
            }

            let wide_root = to_wide_null(&root);
            let dtype = unsafe { GetDriveTypeW(wide_root.as_ptr()) };
            let include = dtype == DRIVE_FIXED || is_lib || is_data_drive;
            if !include {
                continue;
            }

            if let Some((total_bytes, available_bytes)) = query_disk_space(&root) {
                let default_name = match dtype {
                    DRIVE_REMOVABLE => "External Drive",
                    DRIVE_REMOTE => "Network Drive",
                    _ => "Local Disk",
                };
                let label = match query_volume_label(&root) {
                    Some(v) => format!("{} ({}:)", v, letter),
                    None => format!("{} ({}:)", default_name, letter),
                };
                drives.push(DriveStorageInfo {
                    id: root.clone(),
                    label,
                    mount_path: root,
                    total_bytes,
                    available_bytes,
                    used_bytes: total_bytes.saturating_sub(available_bytes),
                    is_library_drive: is_lib,
                    is_removable: dtype == DRIVE_REMOVABLE,
                    library_folder_names: lib_folders,
                });
            }
        }

        // Also include any mounted UNC network shares configured as library folders
        for root in unc_roots {
            let key = root.to_ascii_lowercase();
            let lib_folders = library_by_root.get(&key).cloned().unwrap_or_default();
            if let Some((total_bytes, available_bytes)) = query_disk_space(&root) {
                let clean = root.trim_end_matches('\\').to_string();
                drives.push(DriveStorageInfo {
                    id: root.clone(),
                    label: clean,
                    mount_path: root,
                    total_bytes,
                    available_bytes,
                    used_bytes: total_bytes.saturating_sub(available_bytes),
                    is_library_drive: true,
                    is_removable: false,
                    library_folder_names: lib_folders,
                });
            }
        }

        drives.sort_by(|a, b| {
            b.is_library_drive
                .cmp(&a.is_library_drive)
                .then_with(|| a.mount_path.cmp(&b.mount_path))
        });

        let total_bytes: u64 = drives.iter().map(|d| d.total_bytes).sum();
        let available_bytes: u64 = drives.iter().map(|d| d.available_bytes).sum();
        let used_bytes = total_bytes.saturating_sub(available_bytes);

        let has_lib_drives = drives.iter().any(|d| d.is_library_drive);
        let (library_drives_total_bytes, library_drives_available_bytes) = if has_lib_drives {
            (
                drives
                    .iter()
                    .filter(|d| d.is_library_drive)
                    .map(|d| d.total_bytes)
                    .sum(),
                drives
                    .iter()
                    .filter(|d| d.is_library_drive)
                    .map(|d| d.available_bytes)
                    .sum(),
            )
        } else {
            (total_bytes, available_bytes)
        };

        SystemStorageInfo {
            total_bytes,
            available_bytes,
            used_bytes,
            library_drives_total_bytes,
            library_drives_available_bytes,
            drives,
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod unix_storage {
    use super::*;
    use std::collections::HashSet;
    use std::os::unix::fs::MetadataExt;

    struct DfEntry {
        fs_name: String,
        total_bytes: u64,
        available_bytes: u64,
        mount_point: String,
    }

    fn parse_df_kp_line(line: &str) -> Option<DfEntry> {
        let mut spans: Vec<(usize, usize, &str)> = Vec::new();
        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if start < i {
                spans.push((start, i, &line[start..i]));
            }
        }
        if spans.len() < 5 {
            return None;
        }
        // Locate the capacity percentage token (e.g. "42%") preceded by 3 integer KB columns:
        // [total_kb, used_kb, avail_kb, pct%, mount_point...]
        for idx in 3..spans.len() {
            let tok = spans[idx].2;
            let is_pct = tok.ends_with('%')
                && tok.len() >= 2
                && tok[..tok.len() - 1].chars().all(|c| c.is_ascii_digit());
            if !is_pct {
                continue;
            }
            let Ok(total_kb) = spans[idx - 3].2.parse::<u64>() else {
                continue;
            };
            let Ok(_used_kb) = spans[idx - 2].2.parse::<u64>() else {
                continue;
            };
            let Ok(avail_kb) = spans[idx - 1].2.parse::<u64>() else {
                continue;
            };
            let mount_point = line[spans[idx].1..].trim().to_string();
            if mount_point.is_empty() || total_kb == 0 {
                continue;
            }
            let fs_name = line[..spans[idx - 3].0].trim().to_string();
            let total_bytes = total_kb.saturating_mul(1024);
            let available_bytes = avail_kb.saturating_mul(1024).min(total_bytes);
            return Some(DfEntry {
                fs_name,
                total_bytes,
                available_bytes,
                mount_point,
            });
        }
        None
    }

    fn query_df_path(path: &Path) -> Option<DfEntry> {
        let output = Command::new("df").arg("-kP").arg(path).output().ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines().skip(1) {
            if let Some(entry) = parse_df_kp_line(line) {
                return Some(entry);
            }
        }
        None
    }

    fn is_virtual_fs(fs_name: &str, mount_point: &str) -> bool {
        if mount_point == "/" {
            return false;
        }
        let lower = fs_name.to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "tmpfs" | "devtmpfs" | "proc" | "sysfs" | "devfs" | "squashfs" | "cgroup" | "cgroup2"
        ) || mount_point.starts_with("/proc")
            || mount_point.starts_with("/sys")
            || mount_point.starts_with("/dev")
            || mount_point.starts_with("/run")
            || mount_point.starts_with("/snap")
    }

    pub fn collect_system_storage(
        folders: &[LibraryFolder],
        data_dir: &Path,
    ) -> SystemStorageInfo {
        let mut by_dev: HashMap<u64, DriveStorageInfo> = HashMap::new();
        let mut seen_mounts: HashSet<String> = HashSet::new();

        let mut register_path = |path: &Path, lib_folder_name: Option<&str>, force_include: bool| {
            let Ok(meta) = fs::metadata(path) else {
                return;
            };
            let dev_id = meta.dev();
            if let Some(existing) = by_dev.get_mut(&dev_id) {
                if let Some(name) = lib_folder_name {
                    existing.is_library_drive = true;
                    if !existing.library_folder_names.iter().any(|n| n == name) {
                        existing.library_folder_names.push(name.to_string());
                    }
                }
                return;
            }
            let Some(entry) = query_df_path(path) else {
                return;
            };
            if !force_include && is_virtual_fs(&entry.fs_name, &entry.mount_point) {
                return;
            }
            if !seen_mounts.insert(entry.mount_point.clone()) {
                return;
            }
            let label = if entry.mount_point == "/" {
                if cfg!(target_os = "macos") {
                    "Macintosh HD (/)".to_string()
                } else {
                    "System Volume (/)".to_string()
                }
            } else {
                Path::new(&entry.mount_point)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| format!("{} ({})", n, entry.mount_point))
                    .unwrap_or_else(|| entry.mount_point.clone())
            };
            let is_removable = entry.mount_point.starts_with("/Volumes/")
                || entry.mount_point.starts_with("/media/")
                || entry.mount_point.starts_with("/run/media/")
                || entry.mount_point.starts_with("/mnt/");
            let lib_names = lib_folder_name
                .map(|n| vec![n.to_string()])
                .unwrap_or_default();
            by_dev.insert(
                dev_id,
                DriveStorageInfo {
                    id: entry.mount_point.clone(),
                    label,
                    mount_path: entry.mount_point,
                    total_bytes: entry.total_bytes,
                    available_bytes: entry.available_bytes,
                    used_bytes: entry.total_bytes.saturating_sub(entry.available_bytes),
                    is_library_drive: lib_folder_name.is_some(),
                    is_removable,
                    library_folder_names: lib_names,
                },
            );
        };

        // 1. Register library folders first so their volumes are marked as library drives
        for f in folders {
            let p = Path::new(&f.root_path);
            if p.exists() {
                register_path(p, Some(&f.name), true);
            }
        }

        // 2. Always include root volume & active data directory volume
        register_path(Path::new("/"), None, true);
        if data_dir.exists() {
            register_path(data_dir, None, true);
        }
        let home_dir = Path::new("/home");
        if home_dir.exists() {
            register_path(home_dir, None, false);
        }

        // 3. Include mounted external/secondary volumes
        let mut extra_bases = vec![PathBuf::from("/Volumes"), PathBuf::from("/mnt")];
        if let Ok(user) = std::env::var("USER") {
            extra_bases.push(PathBuf::from(format!("/media/{}", user)));
            extra_bases.push(PathBuf::from(format!("/run/media/{}", user)));
        }
        for base in extra_bases {
            if let Ok(entries) = fs::read_dir(&base) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        register_path(&p, None, false);
                    }
                }
            }
        }

        let mut drives: Vec<DriveStorageInfo> = by_dev.into_values().collect();
        drives.sort_by(|a, b| {
            b.is_library_drive
                .cmp(&a.is_library_drive)
                .then_with(|| a.mount_path.cmp(&b.mount_path))
        });

        let total_bytes: u64 = drives.iter().map(|d| d.total_bytes).sum();
        let available_bytes: u64 = drives.iter().map(|d| d.available_bytes).sum();
        let used_bytes = total_bytes.saturating_sub(available_bytes);

        let has_lib_drives = drives.iter().any(|d| d.is_library_drive);
        let (library_drives_total_bytes, library_drives_available_bytes) = if has_lib_drives {
            (
                drives
                    .iter()
                    .filter(|d| d.is_library_drive)
                    .map(|d| d.total_bytes)
                    .sum(),
                drives
                    .iter()
                    .filter(|d| d.is_library_drive)
                    .map(|d| d.available_bytes)
                    .sum(),
            )
        } else {
            (total_bytes, available_bytes)
        };

        SystemStorageInfo {
            total_bytes,
            available_bytes,
            used_bytes,
            library_drives_total_bytes,
            library_drives_available_bytes,
            drives,
        }
    }
}

/// Query real remaining system storage across deduplicated system & photo library drives.
#[tauri::command]
pub fn system_storage_get(state: State<'_, AppState>) -> Result<SystemStorageInfo, String> {
    let folders = state.db.list_folders().unwrap_or_default();
    #[cfg(target_os = "windows")]
    {
        Ok(win32_storage::collect_system_storage(
            &folders,
            &state.db.data_dir,
        ))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(unix_storage::collect_system_storage(
            &folders,
            &state.db.data_dir,
        ))
    }
}

/// F10: External Program Launch (Open With saved or user-chosen external application).
#[tauri::command]
pub fn external_program_launch(
    executable_path: String,
    file_paths: Vec<String>,
) -> Result<(), String> {
    let exe = executable_path.trim();
    if exe.is_empty() {
        return Err("No program selected.".to_string());
    }
    let exe_path = Path::new(exe);
    if !exe_path.exists() {
        return Err(format!("Program not found: {}", exe));
    }
    if file_paths.is_empty() {
        return Err("No photo file specified to open.".to_string());
    }

    let ext = exe_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if ext == "lnk" {
            Command::new("cmd")
                .args(["/C", "start", ""])
                .arg(exe)
                .args(&file_paths)
                .creation_flags(0x08000000)
                .spawn()
                .map_err(|e| format!("Failed to launch shortcut: {}", e))?;
            return Ok(());
        }
        if ext == "bat" || ext == "cmd" {
            Command::new("cmd")
                .arg("/C")
                .arg(exe)
                .args(&file_paths)
                .creation_flags(0x08000000)
                .spawn()
                .map_err(|e| format!("Failed to launch script: {}", e))?;
            return Ok(());
        }
    }

    #[cfg(target_os = "macos")]
    {
        if ext == "app" || exe_path.is_dir() {
            Command::new("open")
                .arg("-a")
                .arg(exe)
                .args(&file_paths)
                .spawn()
                .map_err(|e| format!("Failed to launch application: {}", e))?;
            return Ok(());
        }
    }

    let _ = ext;
    Command::new(exe)
        .args(&file_paths)
        .spawn()
        .map_err(|e| format!("Failed to launch program: {}", e))?;
    Ok(())
}

/// F23: Configure cache quota and run LRU eviction or export SQLite catalog backup.
#[tauri::command]
pub fn maintenance_enforce_cache(
    state: State<'_, AppState>,
    max_cache_gb: f64,
) -> Result<i64, String> {
    let max_bytes = (max_cache_gb.max(0.5) * 1024.0 * 1024.0 * 1024.0) as i64;
    state.db.enforce_cache_quota(max_bytes)
}

#[tauri::command]
pub fn maintenance_backup_catalog(
    state: State<'_, AppState>,
    dest_path: String,
) -> Result<String, String> {
    state.db.export_catalog_backup(Path::new(&dest_path))
}

fn build_storage_config(state: &AppState) -> StorageConfigInfo {
    let active_str = state.db.data_dir.to_string_lossy().to_string();
    let default_str = state.default_data_dir.to_string_lossy().to_string();
    let configured = state
        .pending_data_dir
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let target_str = configured.as_deref().unwrap_or(&default_str);
    let active_key = db::normalize_path_key(&active_str);
    let default_key = db::normalize_path_key(&default_str);
    let target_key = db::normalize_path_key(target_str);

    let restart_required = active_key != target_key;
    let is_custom = active_key != default_key || target_key != default_key;

    StorageConfigInfo {
        active_data_dir: active_str,
        default_data_dir: default_str,
        configured_data_dir: configured,
        is_custom,
        is_portable: state.is_portable,
        restart_required,
        catalog_db_path: state.db.db_path.to_string_lossy().to_string(),
        thumbs_db_path: state.db.thumb_db_path.to_string_lossy().to_string(),
        settings_file_path: state.db.settings_path.to_string_lossy().to_string(),
        cache_dir_path: state.db.cache_dir.to_string_lossy().to_string(),
        trash_dir_path: state.db.trash_dir.to_string_lossy().to_string(),
        catalog_bytes: Database::get_file_size_with_wal(&state.db.db_path),
        thumbs_bytes: Database::get_file_size_with_wal(&state.db.thumb_db_path),
        cache_bytes: Database::get_dir_size_bytes(&state.db.cache_dir),
    }
}

#[tauri::command]
pub fn settings_get_storage_config(state: State<'_, AppState>) -> Result<StorageConfigInfo, String> {
    Ok(build_storage_config(&state))
}

/// Configure a custom folder for PicassoPhoto's index DB, thumbnail store, derivative cache,
/// in-app trash, and settings.json. Pass `new_dir: None` (or the default path) to reset to default.
#[tauri::command]
pub fn settings_set_data_dir(
    state: State<'_, AppState>,
    new_dir: Option<String>,
    migrate_existing: bool,
) -> Result<SetDataDirResult, String> {
    let default_str = state.default_data_dir.to_string_lossy().to_string();
    let active_str = state.db.data_dir.to_string_lossy().to_string();

    let requested = new_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (target_path, bootstrap_value): (PathBuf, Option<String>) = match requested {
        Some(ref dir_str)
            if db::normalize_path_key(dir_str) != db::normalize_path_key(&default_str) =>
        {
            (PathBuf::from(dir_str), Some(dir_str.clone()))
        }
        _ => (state.default_data_dir.clone(), None),
    };

    let target_str = target_path.to_string_lossy().to_string();

    // Prevent copying a data directory into a subdirectory of itself
    if migrate_existing && db::is_strict_descendant_path(&target_str, &active_str) {
        return Err(
            "Target folder cannot be a subfolder inside the current index folder when migrating data."
                .to_string(),
        );
    }

    // Create target folder and verify write permissions before changing bootstrap.json
    fs::create_dir_all(&target_path)
        .map_err(|e| format!("Cannot create folder \"{}\": {}", target_str, e))?;
    let probe = target_path.join(".picasso_write_test");
    fs::write(&probe, b"ok")
        .map_err(|e| format!("Folder \"{}\" is not writable: {}", target_str, e))?;
    let _ = fs::remove_file(&probe);

    let same_as_active = db::normalize_path_key(&target_str) == db::normalize_path_key(&active_str);
    let migrated_files = if migrate_existing && !same_as_active {
        state.db.migrate_data_to(&target_path)?
    } else {
        0
    };

    write_bootstrap_data_dir(&state.default_data_dir, bootstrap_value.as_deref())?;
    if let Ok(mut guard) = state.pending_data_dir.lock() {
        *guard = bootstrap_value;
    }

    let config = build_storage_config(&state);
    let restart_required = config.restart_required;
    Ok(SetDataDirResult {
        config,
        migrated_files,
        restart_required,
    })
}

#[tauri::command]
pub fn settings_load_user_settings(state: State<'_, AppState>) -> Result<UserSettings, String> {
    Ok(state.db.load_user_settings())
}

#[tauri::command]
pub fn settings_save_user_settings(
    state: State<'_, AppState>,
    settings: UserSettings,
) -> Result<(), String> {
    state.db.save_user_settings(&settings)
}

#[tauri::command]
pub fn app_restart(app: AppHandle) -> Result<(), String> {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(80));
        app.restart();
    });
    Ok(())
}

/// Consume any media file path passed via OS "Open With" / command-line argument on launch.
#[tauri::command]
pub fn app_take_startup_file(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let mut guard = state.startup_open_file.lock().map_err(|e| e.to_string())?;
    Ok(guard.take())
}

/// Open a JPEG, RAW, image, or video file directly:
/// - If already indexed, immediately returns the existing Asset & LibraryFolder (no duplicate index).
/// - If its parent/ancestor folder is already in the library, indexes just this photo immediately.
/// - If its parent folder is not in the library, registers the parent folder, indexes this photo
///   immediately so it opens right away, and scans the rest of the folder in the background.
#[tauri::command]
pub fn assets_open_file(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
) -> Result<OpenMediaFileResult, String> {
    let path = Path::new(&file_path);
    if !path.exists() || !path.is_file() {
        return Err(format!("File does not exist: {}", file_path));
    }
    let Some((media_type, mime_type)) = media::classify_media(path) else {
        return Err(format!(
            "Unsupported media file type: {}",
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&file_path)
        ));
    };

    // Case 1: Already present in the library index -> reuse existing catalog entry immediately!
    if let Some(existing_id) = state.db.find_asset_id_by_path(&file_path)? {
        if let Some(asset) = state.db.get_asset_by_id(&existing_id)? {
            let folder = state
                .db
                .list_folders()?
                .into_iter()
                .find(|f| f.id == asset.folder_id)
                .ok_or_else(|| "Library folder not found for indexed photo".to_string())?;
            return Ok(OpenMediaFileResult {
                asset,
                folder,
                added_folder_to_library: false,
                added_photo_to_index: false,
            });
        }
    }

    let parent_dir = path
        .parent()
        .ok_or_else(|| "Cannot determine parent folder for file".to_string())?;
    let parent_str = parent_dir.to_string_lossy().to_string();

    // Case 2: Parent or recursive ancestor folder is already in the library -> index just this photo!
    if let Some(existing_folder) = state.db.find_covering_folder(&parent_str)? {
        let maybe_id = state
            .db
            .index_single_file(&existing_folder.id, path, media_type, mime_type, None)?;
        let asset_id = match maybe_id {
            Some(id) => id,
            None => state
                .db
                .find_asset_id_by_path(&file_path)?
                .ok_or_else(|| "Failed to locate indexed photo".to_string())?,
        };
        let asset = state
            .db
            .get_asset_by_id(&asset_id)?
            .ok_or_else(|| "Failed to load indexed photo".to_string())?;
        let folder = state
            .db
            .list_folders()?
            .into_iter()
            .find(|f| f.id == existing_folder.id)
            .unwrap_or(existing_folder);
        return Ok(OpenMediaFileResult {
            asset,
            folder,
            added_folder_to_library: false,
            added_photo_to_index: true,
        });
    }

    // Case 3: Parent folder is NOT yet in the library -> auto-add it, index this photo immediately,
    // and scan the remaining files in the parent folder in the background!
    let reg = state
        .db
        .register_folder_dedup(&parent_str, true, true, false)?;
    let folder = reg.folder;

    for old_id in &reg.absorbed_folder_ids {
        if let Ok(mut map) = state.scan_cancellations.lock() {
            if let Some(flag) = map.remove(old_id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
        state.watcher.unwatch_folder(old_id);
    }

    let _ = state.watcher.watch_folder(
        app.clone(),
        Arc::clone(&state.db),
        folder.id.clone(),
        folder.root_path.clone(),
        folder.is_recursive,
    );

    let maybe_id = state
        .db
        .index_single_file(&folder.id, path, media_type, mime_type, None)?;
    let asset_id = match maybe_id {
        Some(id) => id,
        None => state
            .db
            .find_asset_id_by_path(&file_path)?
            .ok_or_else(|| "Failed to locate newly indexed photo".to_string())?,
    };
    let asset = state
        .db
        .get_asset_by_id(&asset_id)?
        .ok_or_else(|| "Failed to load newly indexed photo".to_string())?;

    if !reg.reused_existing {
        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = state.scan_cancellations.lock() {
            map.insert(folder.id.clone(), Arc::clone(&cancel_flag));
        }
        let db = Arc::clone(&state.db);
        let fid = folder.id.clone();
        let app_bg = app.clone();
        let app_thumbs = app.clone();
        std::thread::spawn(move || {
            let _ = db.scan_folder_with_progress(
                &fid,
                cancel_flag,
                |progress| {
                    let _ = app_bg.emit("library://scan-progress", progress);
                },
                |asset_ids| {
                    let _ = app_thumbs.emit("library://thumbs-updated", asset_ids);
                },
            );
        });
    }

    let refreshed_folder = state
        .db
        .list_folders()?
        .into_iter()
        .find(|f| f.id == folder.id)
        .unwrap_or(folder);

    Ok(OpenMediaFileResult {
        asset,
        folder: refreshed_folder,
        added_folder_to_library: !reg.reused_existing,
        added_photo_to_index: true,
    })
}

/* ================= CLOUD BACKUP (GOOGLE DRIVE & GOOGLE PHOTOS) ================= */

#[tauri::command]
pub fn backup_get_config(state: State<'_, AppState>) -> Result<CloudBackupConfig, String> {
    Ok(cloud_backup::load_public_config(&state.db.data_dir))
}

#[tauri::command]
pub fn backup_update_config(
    state: State<'_, AppState>,
    update: CloudBackupConfigUpdate,
) -> Result<CloudBackupConfig, String> {
    cloud_backup::update_config(&state.db.data_dir, update)
}

#[tauri::command]
pub fn backup_import_google_oauth_json(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<CloudBackupConfig, String> {
    cloud_backup::import_google_oauth_json(&state.db.data_dir, Path::new(&file_path))
}

#[tauri::command]
pub async fn backup_start_google_oauth(
    state: State<'_, AppState>,
    provider: String,
) -> Result<CloudBackupConfig, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state
            .oauth_cancellation
            .lock()
            .map_err(|e| e.to_string())?;
        if let Some(prev) = guard.replace(Arc::clone(&cancel_flag)) {
            prev.store(true, Ordering::Relaxed);
        }
    }
    let data_dir = state.db.data_dir.clone();
    let res = cloud_backup::start_google_oauth(data_dir, provider, Arc::clone(&cancel_flag)).await;
    if let Ok(mut guard) = state.oauth_cancellation.lock() {
        if guard
            .as_ref()
            .map(|c| Arc::ptr_eq(c, &cancel_flag))
            .unwrap_or(false)
        {
            *guard = None;
        }
    }
    res
}

#[tauri::command]
pub fn backup_cancel_google_oauth(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut guard) = state.oauth_cancellation.lock() {
        if let Some(flag) = guard.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn backup_disconnect_provider(
    state: State<'_, AppState>,
    provider: String,
) -> Result<CloudBackupConfig, String> {
    cloud_backup::disconnect_provider(&state.db.data_dir, &provider)
}

#[tauri::command]
pub async fn backup_test_connection(
    state: State<'_, AppState>,
    provider: String,
) -> Result<BackupTestResult, String> {
    let data_dir = state.db.data_dir.clone();
    cloud_backup::test_connection(&data_dir, &provider).await
}

#[tauri::command]
pub async fn backup_assets(
    app: AppHandle,
    state: State<'_, AppState>,
    asset_ids: Vec<String>,
    provider: Option<String>,
) -> Result<BackupAssetsResult, String> {
    let db = Arc::clone(&state.db);
    let app_ev = app.clone();
    cloud_backup::backup_assets(db, asset_ids, provider, move |progress| {
        let _ = app_ev.emit("library://backup-progress", progress);
    })
    .await
}

#[tauri::command]
pub fn backup_open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("URL is empty.".to_string());
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        tauri_plugin_opener::open_url(trimmed, None::<&str>).map_err(|e| e.to_string())
    } else {
        // Local file path (e.g. Google Drive Desktop synced folder file)
        folder_open_in_explorer(
            Path::new(trimmed)
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| trimmed.to_string()),
        )
    }
}

/* ================= ML SUBJECT CLASSIFICATION HELPERS ================= */

/// Return raw 320px JPEG thumbnail bytes for ML subject classification (fast path from `thumbnails.db`,
/// with on-demand generation fallback if not yet cached). Transfers as zero-copy binary `ArrayBuffer`.
#[tauri::command]
pub async fn subjects_get_thumb_bytes(
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = Arc::clone(&state.db);
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        // Fast path: zero catalog DB lock — read straight from thumbnails.db
        if let Some(blob) = db.get_thumb_blob(&asset_id) {
            if media::is_valid_jpeg_structure(&blob) {
                return Ok(blob);
            }
        }

        // Fallback: look up file path and generate thumbnail on demand
        let row: Result<(String, String, i32), _> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, media_type, orientation FROM assets WHERE id = ?1",
                params![&asset_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
        };
        let Ok((fp, media_type, orientation)) = row else {
            return Err(format!("Asset not found: {}", asset_id));
        };
        let path = Path::new(&fp);
        if !path.exists() {
            return Err(format!("File offline or missing: {}", fp));
        }

        if media_type == "video" {
            let thumb = media::generate_video_thumb_jpeg_bytes(path, 320)
                .ok_or_else(|| "Could not extract video frame thumbnail".to_string())?;
            db.put_thumb_blob(&asset_id, &thumb);
            return Ok(thumb);
        }

        let (thumb, _, _, _) = media::generate_thumb_jpeg_bytes(path, &media_type, orientation)?;
        if !thumb.is_empty() {
            db.put_thumb_blob(&asset_id, &thumb);
        }
        Ok(thumb)
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(tauri::ipc::Response::new(bytes))
}

/// Save a batch of ML or user-assigned subject classifications to SQLite in one transaction.
#[tauri::command]
pub fn subjects_save_batch(
    state: State<'_, AppState>,
    items: Vec<SubjectClassificationItem>,
) -> Result<usize, String> {
    state.db.save_subject_classifications(&items)
}

/* ================= ML FACE DETECTION & PEOPLE CLUSTERING ================= */

/// Return a sharp ~960px JPEG image for ML face detection, Laplacian focus scoring, and portrait
/// avatar cropping (falls back to 320px `thumbnails.db` if the original file is offline).
#[tauri::command]
pub async fn faces_get_image_bytes(
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = Arc::clone(&state.db);
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let row: Result<(String, String, i32), _> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, media_type, orientation FROM assets WHERE id = ?1",
                params![&asset_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
        };

        if let Ok((fp, media_type, orientation)) = row {
            if media_type != "video" {
                let path = Path::new(&fp);
                if path.exists() {
                    if let Ok((raw_img, _)) = media::decode_image_with_raw_fallback(path, &media_type) {
                        let upright = media::apply_orientation(raw_img, orientation);
                        let resized = media::fast_resize_simd(&upright, 960, false);
                        if let Ok(jpeg) = media::encode_jpeg_bytes(&resized, 88) {
                            if !jpeg.is_empty() {
                                return Ok(jpeg);
                            }
                        }
                    }
                }
            }
        }

        // Offline / fallback path: use cached 320px thumbnail from thumbnails.db
        if let Some(blob) = db.get_thumb_blob(&asset_id) {
            if media::is_valid_jpeg_structure(&blob) {
                return Ok(blob);
            }
        }

        Err(format!("No decodable image available for asset {}", asset_id))
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn people_list(state: State<'_, AppState>) -> Result<Vec<PersonCluster>, String> {
    state.db.list_people()
}

#[tauri::command]
pub fn faces_save_asset_results(
    state: State<'_, AppState>,
    asset_id: String,
    faces: Vec<DetectedFaceInput>,
) -> Result<Vec<PersonCluster>, String> {
    state.db.save_asset_faces(&asset_id, &faces)
}

#[tauri::command]
pub fn people_rename(
    state: State<'_, AppState>,
    person_id: String,
    name: String,
) -> Result<Vec<PersonCluster>, String> {
    state.db.rename_person(&person_id, &name)
}

#[tauri::command]
pub fn people_merge(
    state: State<'_, AppState>,
    source_person_id: String,
    target_person_id: String,
) -> Result<Vec<PersonCluster>, String> {
    state.db.merge_people(&source_person_id, &target_person_id)
}

#[tauri::command]
pub fn faces_reset_scans(state: State<'_, AppState>) -> Result<(), String> {
    state.db.reset_face_scans()
}

/// Return a crisp upright ~512px JPEG for on-device bird & animal species identification
/// (falls back to cached 320px thumbnail if the original file or external drive is offline).
#[tauri::command]
pub async fn species_get_image_bytes(
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = Arc::clone(&state.db);
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let row: Result<(String, String, i32), _> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, media_type, orientation FROM assets WHERE id = ?1",
                params![&asset_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
        };

        if let Ok((fp, media_type, orientation)) = row {
            if media_type != "video" {
                let path = Path::new(&fp);
                if path.exists() {
                    if let Ok((raw_img, _)) = media::decode_image_with_raw_fallback(path, &media_type) {
                        let upright = media::apply_orientation(raw_img, orientation);
                        let resized = media::fast_resize_simd(&upright, 512, false);
                        if let Ok(jpeg) = media::encode_jpeg_bytes(&resized, 88) {
                            if !jpeg.is_empty() {
                                return Ok(jpeg);
                            }
                        }
                    }
                }
            }
        }

        if let Some(blob) = db.get_thumb_blob(&asset_id) {
            if media::is_valid_jpeg_structure(&blob) {
                return Ok(blob);
            }
        }

        Err(format!("No decodable image available for asset {}", asset_id))
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn species_save_batch(
    state: State<'_, AppState>,
    items: Vec<SpeciesClassificationItem>,
) -> Result<usize, String> {
    state.db.save_species_classifications(&items)
}

#[tauri::command]
pub fn species_reset_scans(state: State<'_, AppState>) -> Result<(), String> {
    state.db.reset_species_scans()
}

/// Return a sharp upright ~1280px JPEG for on-device ML subject & eye-focus quality detection
/// (falls back to cached thumbnail only if the original file or external drive is offline).
#[tauri::command]
pub async fn quality_get_image_bytes(
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = Arc::clone(&state.db);
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let row: Result<(String, String, i32), _> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, media_type, orientation FROM assets WHERE id = ?1",
                params![&asset_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
        };

        if let Ok((fp, media_type, orientation)) = row {
            if media_type != "video" {
                let path = Path::new(&fp);
                if path.exists() {
                    if let Ok((raw_img, _)) = media::decode_image_with_raw_fallback(path, &media_type) {
                        let upright = media::apply_orientation(raw_img, orientation);
                        let resized = media::fast_resize_simd(&upright, 1280, false);
                        if let Ok(jpeg) = media::encode_jpeg_bytes(&resized, 92) {
                            if !jpeg.is_empty() {
                                return Ok(jpeg);
                            }
                        }
                    }
                }
            }
        }

        if let Some(blob) = db.get_thumb_blob(&asset_id) {
            if media::is_valid_jpeg_structure(&blob) {
                return Ok(blob);
            }
        }

        Err(format!("No decodable image available for asset {}", asset_id))
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn quality_save_batch(
    state: State<'_, AppState>,
    items: Vec<QualityClassificationItem>,
) -> Result<usize, String> {
    state.db.save_quality_classifications(&items)
}

#[tauri::command]
pub fn quality_reset_scans(state: State<'_, AppState>) -> Result<(), String> {
    state.db.reset_quality_scans()
}

/// Apply OS-native window theme (and Windows DWM immersive dark mode, caption color, and border color)
/// so the window frame, border, and shadow always harmonize with the active Light / Dark / Black theme.
pub fn apply_native_window_theme(win: &tauri::WebviewWindow, theme: &str) {
    let tauri_theme = if theme == "light" {
        tauri::Theme::Light
    } else {
        tauri::Theme::Dark
    };
    let _ = win.set_theme(Some(tauri_theme));

    #[cfg(target_os = "windows")]
    {
        #[link(name = "dwmapi")]
        extern "system" {
            fn DwmSetWindowAttribute(
                hwnd: *mut std::ffi::c_void,
                dw_attribute: u32,
                pv_attribute: *const std::ffi::c_void,
                cb_attribute: u32,
            ) -> i32;
        }

        const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
        const DWMWA_BORDER_COLOR: u32 = 34;
        const DWMWA_CAPTION_COLOR: u32 = 35;

        fn colorref(r: u8, g: u8, b: u8) -> u32 {
            ((b as u32) << 16) | ((g as u32) << 8) | (r as u32)
        }

        if let Ok(hwnd) = win.hwnd() {
            let dark_mode: i32 = if theme == "light" { 0 } else { 1 };
            let (caption_color, border_color) = match theme {
                "light" => (colorref(0xf7, 0xf8, 0xfa), colorref(0xd6, 0xd9, 0xe2)),
                "oled" => (colorref(0x00, 0x00, 0x00), colorref(0x1e, 0x1e, 0x26)),
                _ => (colorref(0x13, 0x13, 0x17), colorref(0x2b, 0x2b, 0x34)),
            };
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_USE_IMMERSIVE_DARK_MODE,
                    (&dark_mode as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_CAPTION_COLOR,
                    (&caption_color as *const u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_BORDER_COLOR,
                    (&border_color as *const u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
    }
}

#[tauri::command]
pub fn window_apply_theme(app: AppHandle, theme: String) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        apply_native_window_theme(&win, &theme);
    }
    Ok(())
}

/* ================= F16: HIDE PEOPLE & EXPORT XMP FACE REGIONS ================= */

#[tauri::command]
pub fn people_set_hidden(
    state: State<'_, AppState>,
    person_id: String,
    hidden: bool,
) -> Result<Vec<PersonCluster>, String> {
    state.db.set_person_hidden(&person_id, hidden)
}

#[tauri::command]
pub async fn people_export_xmp(
    state: State<'_, AppState>,
    asset_ids: Option<Vec<String>>,
) -> Result<usize, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let target_ids: Vec<String> = match asset_ids {
            Some(ids) if !ids.is_empty() => ids,
            _ => {
                let conn = db.conn.lock().map_err(|e| e.to_string())?;
                let mut stmt = conn
                    .prepare(
                        "SELECT DISTINCT fd.asset_id
                         FROM face_detections fd
                         INNER JOIN people p ON p.id = fd.person_id
                         INNER JOIN assets a ON a.id = fd.asset_id
                         WHERE a.is_trashed = 0 AND p.is_hidden = 0 AND p.name != ''",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                rows.filter_map(|r| r.ok()).collect()
            }
        };

        let mut exported = 0usize;
        for id in target_ids {
            if let Ok(Some(asset)) = db.get_asset_by_id(&id) {
                let regions = db.get_face_regions_for_asset(&id);
                if regions.is_empty() {
                    continue;
                }
                if media::write_xmp_sidecar(
                    Path::new(&asset.file_path),
                    asset.title.as_deref(),
                    asset.ai_caption.as_deref(),
                    asset.creator.as_deref(),
                    asset.copyright.as_deref(),
                    &asset.tags,
                    if asset.rating > 0 { Some(asset.rating) } else { None },
                    &regions,
                )
                .is_ok()
                {
                    exported += 1;
                }
            }
        }
        Ok(exported)
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ================= F17: VISUAL SIMILARITY & COLOR BACKFILL ================= */

#[tauri::command]
pub async fn assets_find_similar(
    state: State<'_, AppState>,
    asset_id: String,
    limit: Option<usize>,
) -> Result<Vec<SimilarAssetResult>, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        db.find_similar_assets(&asset_id, limit.unwrap_or(60))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn assets_backfill_visual_index(
    state: State<'_, AppState>,
    max_items: Option<usize>,
) -> Result<usize, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        Ok(db.backfill_visual_index(max_items.unwrap_or(5000)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ================= F19 & F21: BATCH METADATA (XMP/IPTC) & SMART RENAMER ================= */

#[tauri::command]
pub async fn assets_batch_update_metadata(
    state: State<'_, AppState>,
    req: BatchMetadataUpdateRequest,
) -> Result<usize, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || db.batch_update_metadata(&req))
        .await
        .map_err(|e| e.to_string())?
}

fn sanitize_filename_part(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.trim().chars() {
        if matches!(
            ch,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
        ) {
            out.push('_');
        } else if ch.is_whitespace() {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let collapsed = out.trim_matches(|c| c == '_' || c == '.' || c == '-');
    collapsed.chars().take(64).collect()
}

fn render_rename_template(template: &str, asset: &Asset, seq: usize) -> String {
    let dt = DateTime::parse_from_rfc3339(&asset.effective_date)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now());
    let orig_stem = Path::new(&asset.file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("photo");
    let camera = asset
        .exif
        .as_ref()
        .and_then(|e| e.camera_model.as_deref())
        .map(sanitize_filename_part)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Camera".to_string());
    let lens = asset
        .exif
        .as_ref()
        .and_then(|e| e.lens_model.as_deref())
        .map(sanitize_filename_part)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Lens".to_string());
    let species = asset
        .species_name
        .as_deref()
        .or(asset.species_family.as_deref())
        .map(sanitize_filename_part)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Photo".to_string());
    let subject = asset
        .subject_category
        .as_deref()
        .map(sanitize_filename_part)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "General".to_string());

    let mut rendered = template
        .replace("{YYYY}", &format!("{:04}", dt.year()))
        .replace("{MM}", &format!("{:02}", dt.month()))
        .replace("{DD}", &format!("{:02}", dt.day()))
        .replace("{HH}", &format!("{:02}", dt.hour()))
        .replace("{mm}", &format!("{:02}", dt.minute()))
        .replace("{ss}", &format!("{:02}", dt.second()))
        .replace("{Camera}", &camera)
        .replace("{Lens}", &lens)
        .replace("{Species}", &species)
        .replace("{Subject}", &subject)
        .replace("{Original}", &sanitize_filename_part(orig_stem));

    // Handle `{Seq}` and `{Seq:0001}` style padded sequence tokens
    while let Some(start) = rendered.find("{Seq") {
        let rest = &rendered[start..];
        let Some(end_rel) = rest.find('}') else {
            break;
        };
        let token = &rest[..=end_rel];
        let width = token
            .strip_prefix("{Seq:")
            .and_then(|s| s.strip_suffix('}'))
            .map(|pad| pad.len().clamp(1, 8))
            .unwrap_or(4);
        let replacement = format!("{:0width$}", seq, width = width);
        rendered.replace_range(start..start + end_rel + 1, &replacement);
    }

    let safe = sanitize_filename_part(&rendered);
    if safe.is_empty() {
        format!("{}_{:04}", sanitize_filename_part(orig_stem), seq)
    } else {
        safe
    }
}

fn find_paired_sibling(asset: &Asset) -> Option<PathBuf> {
    if let Some(ref pr) = asset.paired_raw_path {
        let p = PathBuf::from(pr);
        if p.exists() {
            return Some(p);
        }
    }
    let src = Path::new(&asset.file_path);
    let parent = src.parent()?;
    let stem = src.file_stem()?.to_str()?;
    let cur_ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let candidates: &[&str] = if asset.media_type == "raw" {
        &["jpg", "JPG", "jpeg", "JPEG"]
    } else if asset.media_type == "jpeg" {
        media::RAW_EXTENSIONS
    } else {
        return None;
    };
    for ext in candidates {
        if ext.to_ascii_lowercase() == cur_ext {
            continue;
        }
        let p_lower = parent.join(format!("{}.{}", stem, ext));
        if p_lower.exists() {
            return Some(p_lower);
        }
        let p_upper = parent.join(format!("{}.{}", stem, ext.to_ascii_uppercase()));
        if p_upper.exists() {
            return Some(p_upper);
        }
    }
    None
}

fn build_rename_preview(
    db: &Database,
    asset_ids: &[String],
    template: &str,
    start_seq: usize,
) -> Result<Vec<BatchRenamePreviewItem>, String> {
    let mut assets_list = Vec::with_capacity(asset_ids.len());
    for id in asset_ids {
        if let Ok(Some(a)) = db.get_asset_by_id(id) {
            assets_list.push(a);
        }
    }

    let source_keys: HashSet<String> = assets_list
        .iter()
        .map(|a| db::normalize_path_key(&a.file_path))
        .collect();
    let mut seen_targets: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(assets_list.len());

    for (idx, asset) in assets_list.iter().enumerate() {
        let src = Path::new(&asset.file_path);
        let parent = src.parent().unwrap_or_else(|| Path::new(""));
        let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("");
        let new_stem = render_rename_template(template, asset, start_seq + idx);
        let new_name = if ext.is_empty() {
            new_stem.clone()
        } else {
            format!("{}.{}", new_stem, ext)
        };
        let new_path_buf = parent.join(&new_name);
        let new_path = new_path_buf.to_string_lossy().to_string();
        let new_key = db::normalize_path_key(&new_path);
        let old_key = db::normalize_path_key(&asset.file_path);

        let paired = find_paired_sibling(asset);
        let (paired_old_path, paired_new_path) = match paired {
            Some(p) => {
                let p_ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
                let p_new = if p_ext.is_empty() {
                    parent.join(&new_stem)
                } else {
                    parent.join(format!("{}.{}", new_stem, p_ext))
                };
                (
                    Some(p.to_string_lossy().to_string()),
                    Some(p_new.to_string_lossy().to_string()),
                )
            }
            None => (None, None),
        };

        let mut conflict = false;
        let mut reason = None;
        if !src.exists() {
            conflict = true;
            reason = Some("Source file missing".to_string());
        } else if !seen_targets.insert(new_key.clone()) {
            conflict = true;
            reason = Some("Duplicate target name in batch".to_string());
        } else if new_key != old_key && new_path_buf.exists() && !source_keys.contains(&new_key) {
            conflict = true;
            reason = Some("File already exists".to_string());
        }

        out.push(BatchRenamePreviewItem {
            asset_id: asset.id.clone(),
            old_path: asset.file_path.clone(),
            old_name: asset.file_name.clone(),
            new_name,
            new_path,
            paired_old_path,
            paired_new_path,
            conflict,
            reason,
        });
    }

    Ok(out)
}

#[tauri::command]
pub fn assets_preview_batch_rename(
    state: State<'_, AppState>,
    asset_ids: Vec<String>,
    template: String,
    start_seq: Option<usize>,
) -> Result<Vec<BatchRenamePreviewItem>, String> {
    build_rename_preview(&state.db, &asset_ids, &template, start_seq.unwrap_or(1))
}

#[tauri::command]
pub async fn assets_execute_batch_rename(
    state: State<'_, AppState>,
    asset_ids: Vec<String>,
    template: String,
    start_seq: Option<usize>,
) -> Result<BatchRenameExecuteResult, String> {
    let db = Arc::clone(&state.db);
    let watcher = Arc::clone(&state.watcher);
    tauri::async_runtime::spawn_blocking(move || {
        let _watcher_pause = watcher.pause_guard();
        let items = build_rename_preview(&db, &asset_ids, &template, start_seq.unwrap_or(1))?;
        let batch_id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let mut renamed_count = 0usize;
        let mut paired_renamed_count = 0usize;
        let mut skipped_count = 0usize;
        let mut errors = Vec::new();

        // Phase 1: Rename non-conflicting changed files via unique temp paths to avoid intra-batch collisions
        let mut staged: Vec<(BatchRenamePreviewItem, PathBuf, Option<PathBuf>)> = Vec::new();
        for item in items {
            if item.conflict || db::normalize_path_key(&item.old_path) == db::normalize_path_key(&item.new_path) {
                skipped_count += 1;
                continue;
            }
            let src = PathBuf::from(&item.old_path);
            let tmp = src.with_file_name(format!(".picasso_ren_{}", Uuid::new_v4()));
            if let Err(e) = fs::rename(&src, &tmp) {
                errors.push(format!("{}: {}", item.old_name, e));
                continue;
            }
            let mut paired_tmp = None;
            if let Some(ref p_old) = item.paired_old_path {
                let p_src = PathBuf::from(p_old);
                if p_src.exists() {
                    let pt = p_src.with_file_name(format!(".picasso_ren_p_{}", Uuid::new_v4()));
                    if fs::rename(&p_src, &pt).is_ok() {
                        paired_tmp = Some(pt);
                    }
                }
            }
            staged.push((item, tmp, paired_tmp));
        }

        // Phase 2: Move temp paths to final targets, sync `.xmp` sidecars, update SQLite & record undo history
        let mut conn = db.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (item, tmp, paired_tmp) in staged {
            let dst = PathBuf::from(&item.new_path);
            if let Err(e) = fs::rename(&tmp, &dst) {
                let _ = fs::rename(&tmp, &item.old_path);
                if let (Some(pt), Some(ref po)) = (paired_tmp, &item.paired_old_path) {
                    let _ = fs::rename(&pt, po);
                }
                errors.push(format!("{}: {}", item.old_name, e));
                continue;
            }

            // Sync sibling .xmp sidecar if present
            let old_xmp = Path::new(&item.old_path).with_extension("xmp");
            if old_xmp.exists() {
                let new_xmp = dst.with_extension("xmp");
                let _ = fs::rename(&old_xmp, &new_xmp);
            }

            let mut actual_paired_new: Option<String> = None;
            if let (Some(pt), Some(ref pn)) = (paired_tmp, &item.paired_new_path) {
                if fs::rename(&pt, pn).is_ok() {
                    actual_paired_new = Some(pn.clone());
                    paired_renamed_count += 1;
                    // Update paired asset row if also indexed in catalog
                    if let Some(ref po) = item.paired_old_path {
                        let p_new_name = Path::new(pn)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&item.new_name);
                        let _ = tx.execute(
                            "UPDATE assets SET file_path = ?1, file_name = ?2 WHERE file_path = ?3",
                            params![pn, p_new_name, po],
                        );
                    }
                } else if let Some(ref po) = item.paired_old_path {
                    let _ = fs::rename(&pt, po);
                }
            }

            let _ = tx.execute(
                "UPDATE assets SET file_path = ?1, file_name = ?2, paired_raw_path = COALESCE(?3, paired_raw_path) WHERE id = ?4",
                params![item.new_path, item.new_name, actual_paired_new, item.asset_id],
            );
            let _ = tx.execute(
                "INSERT INTO rename_history (batch_id, asset_id, old_path, new_path, paired_old_path, paired_new_path, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    batch_id,
                    item.asset_id,
                    item.old_path,
                    item.new_path,
                    item.paired_old_path,
                    actual_paired_new,
                    now
                ],
            );
            renamed_count += 1;
        }
        tx.commit().map_err(|e| e.to_string())?;

        Ok(BatchRenameExecuteResult {
            batch_id,
            renamed_count,
            paired_renamed_count,
            skipped_count,
            errors,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn assets_undo_batch_rename(
    state: State<'_, AppState>,
    batch_id: String,
) -> Result<usize, String> {
    let db = Arc::clone(&state.db);
    let watcher = Arc::clone(&state.watcher);
    tauri::async_runtime::spawn_blocking(move || {
        let _watcher_pause = watcher.pause_guard();
        let rows: Vec<(String, String, String, Option<String>, Option<String>)> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT asset_id, old_path, new_path, paired_old_path, paired_new_path
                     FROM rename_history
                     WHERE batch_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map(params![&batch_id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })
                .map_err(|e| e.to_string())?;
            mapped.filter_map(|r| r.ok()).collect()
        };

        let mut reverted = 0usize;
        let mut conn = db.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (asset_id, old_path, new_path, p_old, p_new) in rows {
            let cur = Path::new(&new_path);
            let orig = Path::new(&old_path);
            if cur.exists() && fs::rename(cur, orig).is_ok() {
                let new_xmp = cur.with_extension("xmp");
                if new_xmp.exists() {
                    let _ = fs::rename(&new_xmp, orig.with_extension("xmp"));
                }
                let orig_name = orig
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("photo");
                let _ = tx.execute(
                    "UPDATE assets SET file_path = ?1, file_name = ?2, paired_raw_path = COALESCE(?3, paired_raw_path) WHERE id = ?4",
                    params![old_path, orig_name, p_old, asset_id],
                );
                if let (Some(ref po), Some(ref pn)) = (&p_old, &p_new) {
                    if Path::new(pn).exists() && fs::rename(pn, po).is_ok() {
                        let po_name = Path::new(po)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(orig_name);
                        let _ = tx.execute(
                            "UPDATE assets SET file_path = ?1, file_name = ?2 WHERE file_path = ?3",
                            params![po, po_name, pn],
                        );
                    }
                }
                reverted += 1;
            }
        }
        let _ = tx.execute(
            "DELETE FROM rename_history WHERE batch_id = ?1",
            params![&batch_id],
        );
        tx.commit().map_err(|e| e.to_string())?;
        Ok(reverted)
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ================= F22: GOOGLE TAKEOUT REPAIR, FOLDER RE-SORT & DRIVE CONSOLIDATION ================= */

fn resolve_takeout_media_for_json(json_path: &Path) -> Option<PathBuf> {
    let parent = json_path.parent()?;
    let fname = json_path.file_name()?.to_str()?;
    let stem_without_json = fname
        .strip_suffix(".supplemental-metadata.json")
        .or_else(|| fname.strip_suffix(".supplemental-metada.json"))
        .or_else(|| fname.strip_suffix(".json"))?;

    let direct = parent.join(stem_without_json);
    if direct.is_file() && media::classify_media(&direct).is_some() {
        return Some(direct);
    }

    // Handle Google Takeout numbered suffixes e.g. `IMG_001.JPG(1).json` -> `IMG_001(1).JPG`
    if let Some(paren_idx) = stem_without_json.rfind('(') {
        if stem_without_json.ends_with(')') {
            let suffix_num = &stem_without_json[paren_idx..];
            let base = &stem_without_json[..paren_idx];
            if let Some(dot_idx) = base.rfind('.') {
                let candidate = parent.join(format!("{}{}{}", &base[..dot_idx], suffix_num, &base[dot_idx..]));
                if candidate.is_file() && media::classify_media(&candidate).is_some() {
                    return Some(candidate);
                }
            }
        }
    }

    // Handle truncated 46-character Takeout stems by prefix match inside same directory
    if stem_without_json.len() >= 20 {
        let prefix = stem_without_json.to_ascii_lowercase();
        if let Ok(rd) = fs::read_dir(parent) {
            for entry in rd.flatten() {
                let p = entry.path();
                if !p.is_file() || media::classify_media(&p).is_none() {
                    continue;
                }
                if let Some(n) = p.file_name().and_then(|s| s.to_str()) {
                    if n.to_ascii_lowercase().starts_with(&prefix) {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn library_takeout_repair(
    state: State<'_, AppState>,
    folder_path: String,
    dry_run: bool,
    write_xmp: bool,
) -> Result<TakeoutRepairResult, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(&folder_path);
        if !root.exists() {
            return Err(format!("Folder does not exist: {}", folder_path));
        }

        let mut matched_files = 0usize;
        let mut dates_restored = 0usize;
        let mut gps_restored = 0usize;
        let mut descriptions_restored = 0usize;
        let mut xmp_written = 0usize;
        let mut sample_changes = Vec::new();
        let mut errors = Vec::new();

        // Build fast normalized-path -> asset_id lookup once
        let path_to_id: HashMap<String, String> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare("SELECT id, file_path FROM assets WHERE is_trashed = 0")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok())
                .map(|(id, fp)| (db::normalize_path_key(&fp), id))
                .collect()
        };

        let mut pending_updates: Vec<(
            Option<String>,
            PathBuf,
            Option<String>,
            Option<(f64, f64)>,
            Option<String>,
        )> = Vec::new();

        for entry in WalkDir::new(&root).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            if p.extension()
                .and_then(|s| s.to_str())
                .map(|s| !s.eq_ignore_ascii_case("json"))
                .unwrap_or(true)
            {
                continue;
            }
            let Ok(raw) = fs::read_to_string(p) else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                continue;
            };
            // Verify this is a Google Photos Takeout media JSON
            let taken_ts = val
                .pointer("/photoTakenTime/timestamp")
                .and_then(|v| {
                    v.as_str()
                        .and_then(|s| s.parse::<i64>().ok())
                        .or_else(|| v.as_i64())
                })
                .and_then(|secs| DateTime::from_timestamp(secs, 0))
                .map(|dt| dt.to_rfc3339());

            let gps = ["/geoData", "/geoDataExif"].iter().find_map(|ptr| {
                let lat = val.pointer(&format!("{}/latitude", ptr))?.as_f64()?;
                let lon = val.pointer(&format!("{}/longitude", ptr))?.as_f64()?;
                if (lat.abs() > 0.0001 || lon.abs() > 0.0001)
                    && (-90.0..=90.0).contains(&lat)
                    && (-180.0..=180.0).contains(&lon)
                {
                    Some((lat, lon))
                } else {
                    None
                }
            });

            let description = val
                .get("description")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());

            if taken_ts.is_none() && gps.is_none() && description.is_none() {
                continue;
            }

            let Some(media_path) = resolve_takeout_media_for_json(p) else {
                continue;
            };
            matched_files += 1;
            if taken_ts.is_some() {
                dates_restored += 1;
            }
            if gps.is_some() {
                gps_restored += 1;
            }
            if description.is_some() {
                descriptions_restored += 1;
            }
            if sample_changes.len() < 12 {
                let fname = media_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("photo");
                let mut parts = Vec::new();
                if let Some(ref ts) = taken_ts {
                    parts.push(format!("date {}", &ts[..10.min(ts.len())]));
                }
                if let Some((lat, lon)) = gps {
                    parts.push(format!("GPS {:.3}, {:.3}", lat, lon));
                }
                if description.is_some() {
                    parts.push("caption".to_string());
                }
                sample_changes.push(format!("{} -> {}", fname, parts.join(" · ")));
            }

            let key = db::normalize_path_key(&media_path.to_string_lossy());
            let asset_id = path_to_id.get(&key).cloned();
            pending_updates.push((asset_id, media_path, taken_ts, gps, description));
        }

        if !dry_run && !pending_updates.is_empty() {
            let now = Utc::now().to_rfc3339();
            {
                let mut conn = db.conn.lock().map_err(|e| e.to_string())?;
                let tx = conn.transaction().map_err(|e| e.to_string())?;
                for (asset_id, _, taken_ts, gps, description) in &pending_updates {
                    if let Some(id) = asset_id {
                        if let Some(ts) = taken_ts {
                            let _ = tx.execute(
                                "UPDATE assets
                                 SET captured_at = ?1, effective_date = ?1, effective_date_override = ?1, effective_date_source = 'exif'
                                 WHERE id = ?2",
                                params![ts, id],
                            );
                        }
                        if let Some((lat, lon)) = gps {
                            let _ = tx.execute(
                                "UPDATE assets
                                 SET location_lat = COALESCE(location_lat, ?1),
                                     location_lon = COALESCE(location_lon, ?2),
                                     location_source = COALESCE(location_source, 'user')
                                 WHERE id = ?3",
                                params![lat, lon, id],
                            );
                        }
                        if let Some(desc) = description {
                            let _ = tx.execute(
                                "INSERT INTO asset_ai_analysis (asset_id, caption, analyzed_at)
                                 VALUES (?1, ?2, ?3)
                                 ON CONFLICT(asset_id) DO UPDATE SET caption = COALESCE(asset_ai_analysis.caption, excluded.caption)",
                                params![id, desc, now],
                            );
                        }
                    }
                }
                tx.commit().map_err(|e| e.to_string())?;
            }

            if write_xmp {
                for (_, media_path, _, _, description) in &pending_updates {
                    match media::write_xmp_sidecar(
                        media_path,
                        None,
                        description.as_deref(),
                        None,
                        None,
                        &[],
                        None,
                        &[],
                    ) {
                        Ok(_) => xmp_written += 1,
                        Err(e) => errors.push(e),
                    }
                }
            }
        }

        Ok(TakeoutRepairResult {
            dry_run,
            matched_files,
            dates_restored,
            gps_restored,
            descriptions_restored,
            xmp_written,
            sample_changes,
            errors,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn resolve_media_date_ymd(path: &Path, media_type: &str, file_size: u64) -> (String, String, String) {
    let hdr = media::scan_header_single_open(path, media_type, file_size);
    let ts_opt = hdr.captured_at.or_else(|| {
        fs::metadata(path)
            .ok()
            .and_then(|m| m.modified().ok())
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339())
    });
    let dt = ts_opt
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(Utc::now);
    (
        format!("{:04}", dt.year()),
        format!("{:02}", dt.month()),
        format!("{:02}", dt.day()),
    )
}

#[tauri::command]
pub async fn library_resort_folder(
    state: State<'_, AppState>,
    source_folder: String,
    target_root: String,
    move_files: bool,
    dry_run: bool,
) -> Result<FolderResortResult, String> {
    let db = Arc::clone(&state.db);
    let watcher = Arc::clone(&state.watcher);
    tauri::async_runtime::spawn_blocking(move || {
        let _watcher_pause = if !dry_run { Some(watcher.pause_guard()) } else { None };
        let src_root = PathBuf::from(&source_folder);
        let dst_root = PathBuf::from(&target_root);
        if !src_root.exists() {
            return Err(format!("Source folder does not exist: {}", source_folder));
        }

        let mut total_files = 0usize;
        let mut planned_or_moved = 0usize;
        let mut skipped_existing = 0usize;
        let mut sample_moves = Vec::new();
        let mut errors = Vec::new();
        let mut db_path_updates: Vec<(String, String, String)> = Vec::new();

        for entry in WalkDir::new(&src_root).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            let Some((mtype, _)) = media::classify_media(p) else {
                continue;
            };
            total_files += 1;
            let file_size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let fname = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("photo")
                .to_string();
            let (y, m, d) = resolve_media_date_ymd(p, mtype, file_size);
            let day_dir = dst_root.join(&y).join(&m).join(&d);
            let dest_path = day_dir.join(&fname);

            if db::normalize_path_key(&p.to_string_lossy())
                == db::normalize_path_key(&dest_path.to_string_lossy())
            {
                skipped_existing += 1;
                continue;
            }
            if dest_path.exists() {
                skipped_existing += 1;
                continue;
            }

            if sample_moves.len() < 12 {
                sample_moves.push(format!("{} -> {}/{}/{}/{}", fname, y, m, d, fname));
            }

            if !dry_run {
                if let Err(e) = fs::create_dir_all(&day_dir) {
                    errors.push(format!("{}: {}", fname, e));
                    continue;
                }
                let op_res = if move_files {
                    fs::rename(p, &dest_path).or_else(|_| {
                        fs::copy(p, &dest_path)?;
                        fs::remove_file(p)
                    })
                } else {
                    fs::copy(p, &dest_path).map(|_| ())
                };
                match op_res {
                    Ok(()) => {
                        // Also carry over sibling .xmp if present
                        let xmp_src = p.with_extension("xmp");
                        if xmp_src.exists() {
                            let xmp_dst = dest_path.with_extension("xmp");
                            if move_files {
                                let _ = fs::rename(&xmp_src, &xmp_dst).or_else(|_| {
                                    fs::copy(&xmp_src, &xmp_dst).and_then(|_| fs::remove_file(&xmp_src))
                                });
                            } else {
                                let _ = fs::copy(&xmp_src, &xmp_dst);
                            }
                        }
                        if move_files {
                            db_path_updates.push((
                                p.to_string_lossy().to_string(),
                                dest_path.to_string_lossy().to_string(),
                                fname,
                            ));
                        }
                        planned_or_moved += 1;
                    }
                    Err(e) => errors.push(format!("{}: {}", fname, e)),
                }
            } else {
                planned_or_moved += 1;
            }
        }

        if !dry_run && !db_path_updates.is_empty() {
            let mut conn = db.conn.lock().map_err(|e| e.to_string())?;
            if let Ok(tx) = conn.transaction() {
                for (old_p, new_p, new_name) in db_path_updates {
                    let _ = tx.execute(
                        "UPDATE assets SET file_path = ?1, file_name = ?2 WHERE file_path = ?3",
                        params![new_p, new_name, old_p],
                    );
                }
                let _ = tx.commit();
            };
        }

        Ok(FolderResortResult {
            dry_run,
            total_files,
            planned_or_moved,
            skipped_existing,
            target_root,
            sample_moves,
            errors,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn library_merge_drives(
    source_dirs: Vec<String>,
    target_dir: String,
    dry_run: bool,
) -> Result<DriveMergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if source_dirs.is_empty() {
            return Err("Select at least one source folder to merge.".to_string());
        }
        let target_root = PathBuf::from(&target_dir);
        let mut seen_hashes: HashSet<String> = HashSet::new();

        // Pre-seed seen hashes from any files already in target_dir so merging is idempotent
        if target_root.exists() {
            for entry in WalkDir::new(&target_root).into_iter().filter_map(|e| e.ok()) {
                if entry.file_type().is_file() && media::classify_media(entry.path()).is_some() {
                    if let Ok(h) = media::compute_full_sha256(entry.path()) {
                        seen_hashes.insert(h);
                    }
                }
            }
        }

        let mut scanned_files = 0usize;
        let mut unique_to_copy = 0usize;
        let mut duplicates_skipped = 0usize;
        let mut bytes_saved_dedup = 0i64;
        let mut copied_count = 0usize;
        let mut sample_actions = Vec::new();
        let mut errors = Vec::new();

        for src_str in &source_dirs {
            let src_root = PathBuf::from(src_str);
            if !src_root.exists() {
                errors.push(format!("Folder not found: {}", src_str));
                continue;
            }
            for entry in WalkDir::new(&src_root).into_iter().filter_map(|e| e.ok()) {
                if !entry.file_type().is_file() {
                    continue;
                }
                let p = entry.path();
                let Some((mtype, _)) = media::classify_media(p) else {
                    continue;
                };
                scanned_files += 1;
                let file_size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                let Ok(hash) = media::compute_full_sha256(p) else {
                    errors.push(format!("Unreadable: {}", p.display()));
                    continue;
                };
                if !seen_hashes.insert(hash) {
                    duplicates_skipped += 1;
                    bytes_saved_dedup += file_size as i64;
                    continue;
                }

                unique_to_copy += 1;
                let fname = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("photo")
                    .to_string();
                let (y, m, d) = resolve_media_date_ymd(p, mtype, file_size);
                let day_dir = target_root.join(&y).join(&m).join(&d);
                let mut dest_path = day_dir.join(&fname);
                if dest_path.exists() {
                    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("photo");
                    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
                    let mut n = 1usize;
                    while dest_path.exists() && n < 10_000 {
                        dest_path = if ext.is_empty() {
                            day_dir.join(format!("{}_{}", stem, n))
                        } else {
                            day_dir.join(format!("{}_{}.{}", stem, n, ext))
                        };
                        n += 1;
                    }
                }

                if sample_actions.len() < 12 {
                    sample_actions.push(format!(
                        "{} -> {}/{}/{}/{}",
                        fname,
                        y,
                        m,
                        d,
                        dest_path
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&fname)
                    ));
                }

                if !dry_run {
                    if let Err(e) = fs::create_dir_all(&day_dir) {
                        errors.push(format!("{}: {}", fname, e));
                        continue;
                    }
                    match fs::copy(p, &dest_path) {
                        Ok(_) => {
                            let xmp_src = p.with_extension("xmp");
                            if xmp_src.exists() {
                                let _ = fs::copy(&xmp_src, dest_path.with_extension("xmp"));
                            }
                            copied_count += 1;
                        }
                        Err(e) => errors.push(format!("{}: {}", fname, e)),
                    }
                }
            }
        }

        Ok(DriveMergeResult {
            dry_run,
            scanned_files,
            unique_to_copy,
            duplicates_skipped,
            bytes_saved_dedup,
            copied_count,
            target_dir,
            sample_actions,
            errors,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ================= F23: ARCHIVE HEALTH & BIT-ROT VERIFICATION ================= */

#[tauri::command]
pub fn archive_health_summary(state: State<'_, AppState>) -> Result<ArchiveHealthSummary, String> {
    state.db.get_archive_health_summary()
}

#[tauri::command]
pub async fn archive_health_scrub(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_id: Option<String>,
) -> Result<ArchiveHealthSummary, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let rows: Vec<(String, String, String, String, Option<String>, i64)> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            if let Some(ref fid) = folder_id {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, file_name, file_path, sha256_hash, verified_sha256, file_size_bytes
                         FROM assets
                         WHERE is_trashed = 0 AND folder_id = ?1",
                    )
                    .map_err(|e| e.to_string())?;
                let mapped = stmt
                    .query_map(params![fid], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
                    })
                    .map_err(|e| e.to_string())?;
                mapped.filter_map(|r| r.ok()).collect()
            } else {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, file_name, file_path, sha256_hash, verified_sha256, file_size_bytes
                         FROM assets
                         WHERE is_trashed = 0",
                    )
                    .map_err(|e| e.to_string())?;
                let mapped = stmt
                    .query_map([], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
                    })
                    .map_err(|e| e.to_string())?;
                mapped.filter_map(|r| r.ok()).collect()
            }
        };

        let total = rows.len();
        let mut verified = 0usize;
        let mut corrupted = 0usize;
        let mut missing = 0usize;
        let mut log_batch: Vec<(String, Option<String>, Option<String>, String, Option<String>, bool)> =
            Vec::with_capacity(64);

        let flush_batch = |batch: &mut Vec<(
            String,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
            bool,
        )>| {
            if batch.is_empty() {
                return;
            }
            let now = Utc::now().to_rfc3339();
            if let Ok(mut conn) = db.conn.lock() {
                if let Ok(tx) = conn.transaction() {
                    for (id, expected, actual, status, details, set_baseline) in batch.drain(..) {
                        let _ = tx.execute(
                            "INSERT OR REPLACE INTO integrity_check_logs
                             (asset_id, expected_sha256, actual_sha256, status, details, checked_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                            params![id, expected, actual, status, details, now],
                        );
                        if set_baseline {
                            if let Some(ref h) = actual {
                                let _ = tx.execute(
                                    "UPDATE assets SET verified_sha256 = ?1 WHERE id = ?2",
                                    params![h, id],
                                );
                            }
                        }
                    }
                    let _ = tx.commit();
                }
            }
        };

        for (idx, (id, fname, fpath, fast_fp, verified_sha, expected_size)) in
            rows.into_iter().enumerate()
        {
            let p = Path::new(&fpath);
            if !p.exists() {
                missing += 1;
                log_batch.push((
                    id,
                    verified_sha.or(Some(fast_fp)),
                    None,
                    "missing".to_string(),
                    Some("File not found on disk".to_string()),
                    false,
                ));
            } else {
                let meta_size = fs::metadata(p).map(|m| m.len() as i64).unwrap_or(-1);
                match media::compute_full_sha256(p) {
                    Ok(actual_sha) => {
                        if let Some(ref expected) = verified_sha {
                            if &actual_sha == expected {
                                verified += 1;
                                log_batch.push((
                                    id,
                                    Some(expected.clone()),
                                    Some(actual_sha),
                                    "ok".to_string(),
                                    None,
                                    false,
                                ));
                            } else {
                                corrupted += 1;
                                log_batch.push((
                                    id,
                                    Some(expected.clone()),
                                    Some(actual_sha),
                                    "corrupted".to_string(),
                                    Some("Checksum mismatch (file modified or bit-rot detected)".to_string()),
                                    false,
                                ));
                            }
                        } else {
                            // First full verification: verify fast 64 KB header fingerprint hasn't drifted first!
                            let hdr = media::scan_header_single_open(p, "image", meta_size.max(0) as u64);
                            if !fast_fp.is_empty() && meta_size == expected_size && hdr.fingerprint != fast_fp {
                                corrupted += 1;
                                log_batch.push((
                                    id,
                                    Some(fast_fp),
                                    Some(actual_sha),
                                    "corrupted".to_string(),
                                    Some("Header fingerprint mismatch (bit-rot detected)".to_string()),
                                    false,
                                ));
                            } else {
                                verified += 1;
                                log_batch.push((
                                    id,
                                    Some(actual_sha.clone()),
                                    Some(actual_sha),
                                    "ok".to_string(),
                                    None,
                                    true,
                                ));
                            }
                        }
                    }
                    Err(e) => {
                        corrupted += 1;
                        log_batch.push((
                            id,
                            verified_sha.or(Some(fast_fp)),
                            None,
                            "corrupted".to_string(),
                            Some(format!("Read error: {}", e)),
                            false,
                        ));
                    }
                }
            }

            if log_batch.len() >= 40 {
                flush_batch(&mut log_batch);
            }
            if idx % 10 == 0 || idx + 1 == total {
                let _ = app.emit(
                    "health://progress",
                    ArchiveHealthProgressEvent {
                        checked: idx + 1,
                        total,
                        verified,
                        corrupted,
                        missing,
                        current_file: fname,
                        done: false,
                    },
                );
            }
        }

        flush_batch(&mut log_batch);
        let _ = app.emit(
            "health://progress",
            ArchiveHealthProgressEvent {
                checked: total,
                total,
                verified,
                corrupted,
                missing,
                current_file: String::new(),
                done: true,
            },
        );

        db.get_archive_health_summary()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn archive_restore_from_backup(
    state: State<'_, AppState>,
    asset_id: String,
    backup_source_dir: String,
) -> Result<String, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let (file_name, file_path, expected_sha, fast_fp): (String, String, Option<String>, String) = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_name, file_path, verified_sha256, sha256_hash FROM assets WHERE id = ?1",
                params![&asset_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())?
        };

        let backup_root = PathBuf::from(&backup_source_dir);
        if !backup_root.exists() {
            return Err("Backup folder does not exist.".to_string());
        }

        let mut matched_backup: Option<PathBuf> = None;
        for entry in WalkDir::new(&backup_root).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            let same_name = p
                .file_name()
                .and_then(|s| s.to_str())
                .map(|n| n.eq_ignore_ascii_case(&file_name))
                .unwrap_or(false);
            if !same_name {
                continue;
            }
            if let Some(ref exp) = expected_sha {
                if let Ok(actual) = media::compute_full_sha256(p) {
                    if &actual == exp {
                        matched_backup = Some(p.to_path_buf());
                        break;
                    }
                }
            } else {
                let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
                let hdr = media::scan_header_single_open(p, "image", sz);
                if hdr.fingerprint == fast_fp {
                    matched_backup = Some(p.to_path_buf());
                    break;
                }
            }
        }

        let Some(clean_src) = matched_backup else {
            return Err(format!(
                "No verified backup copy of {} found in {}",
                file_name, backup_source_dir
            ));
        };

        let dst = PathBuf::from(&file_path);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = dst.with_file_name(format!(".picasso_restore_{}", Uuid::new_v4()));
        fs::copy(&clean_src, &tmp).map_err(|e| e.to_string())?;
        if dst.exists() {
            let _ = fs::remove_file(&dst);
        }
        fs::rename(&tmp, &dst).map_err(|e| e.to_string())?;

        if let Ok(new_sha) = media::compute_full_sha256(&dst) {
            let now = Utc::now().to_rfc3339();
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            let _ = conn.execute(
                "UPDATE assets SET verified_sha256 = ?1 WHERE id = ?2",
                params![&new_sha, &asset_id],
            );
            let _ = conn.execute(
                "INSERT OR REPLACE INTO integrity_check_logs
                 (asset_id, expected_sha256, actual_sha256, status, details, checked_at)
                 VALUES (?1, ?2, ?3, 'ok', 'Restored from backup', ?4)",
                params![&asset_id, &new_sha, &new_sha, now],
            );
        }

        Ok(clean_src.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Fast non-blocking reconciliation that prunes indexed assets whose files have been removed on disk
/// across all currently online library folders (offline / disconnected drives are preserved untouched).
#[tauri::command]
pub async fn library_reconcile_missing(state: State<'_, AppState>) -> Result<usize, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || db.reconcile_removed_files())
        .await
        .map_err(|e| e.to_string())?
}
