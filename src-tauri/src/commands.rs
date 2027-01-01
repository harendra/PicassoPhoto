use crate::db::{self, Database};
use crate::media;
use crate::models::*;
use crate::watcher::LibraryWatcher;
use crate::write_bootstrap_data_dir;
use chrono::{DateTime, Duration, Utc};
use image::ImageFormat;
use rusqlite::params;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, State};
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

/// Preview how many photos & videos (and rough size) are waiting to be imported from `source_drive`.
#[tauri::command]
pub async fn imports_preview_source(
    state: State<'_, AppState>,
    source_drive: String,
    skip_duplicates: bool,
) -> Result<ImportSourcePreview, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let src = Path::new(&source_drive);
        if !src.exists() {
            return Err(format!("Source path does not exist: {}", source_drive));
        }

        let existing_hashes: std::collections::HashSet<String> = if skip_duplicates {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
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
        let mut seen_card_hashes: std::collections::HashSet<String> = Default::default();

        for entry in WalkDir::new(src).into_iter().filter_map(|e| e.ok()) {
            let path = entry.path();
            if !path.is_file() || should_skip_walk_path(path) {
                continue;
            }
            let Some((media_type, _)) = media::classify_media(path) else {
                continue;
            };
            let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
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

            let is_dup = if skip_duplicates {
                if let Ok(fp) = media::compute_fast_fingerprint(path) {
                    if existing_hashes.contains(&fp) || !seen_card_hashes.insert(fp) {
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            } else {
                false
            };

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
        total_files: 0,
        processed_files: 0,
        remaining_files: 0,
        copied_count: 0,
        skipped_duplicates: 0,
        geotagged_count: 0,
        error_count: 0,
        total_bytes: 0,
        copied_bytes: 0,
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
    let status_store = Arc::clone(&state.active_import_status);
    let app_bg = app.clone();
    let jid = job_id.clone();

    std::thread::spawn(move || {
        let mut status = initial_status;
        let emit_status = |st: &ImportProgressEvent| {
            if let Ok(mut g) = status_store.lock() {
                *g = Some(st.clone());
            }
            let _ = app_bg.emit("library://import-progress", st);
        };

        // 1. Discover eligible media files & total rough size
        let mut discovered: Vec<(PathBuf, &'static str, &'static str, u64)> = Vec::new();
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
            let Some((media_type, mime_type)) = media::classify_media(path) else {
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
            let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
            total_bytes = total_bytes.saturating_add(sz);
            discovered.push((path.to_path_buf(), media_type, mime_type, sz));
        }

        status.total_files = discovered.len();
        status.remaining_files = discovered.len();
        status.total_bytes = total_bytes;
        emit_status(&status);

        // 2. Load existing fast fingerprints if duplicate skipping is enabled
        let mut existing_hashes: std::collections::HashSet<String> = if req.skip_duplicates {
            db.conn
                .lock()
                .ok()
                .and_then(|conn| {
                    let mut stmt = conn
                        .prepare("SELECT sha256_hash FROM assets WHERE sha256_hash != '' AND is_trashed = 0")
                        .ok()?;
                    let set = stmt
                        .query_map([], |r| r.get::<_, String>(0))
                        .ok()?
                        .filter_map(|r| r.ok())
                        .collect();
                    Some(set)
                })
                .unwrap_or_default()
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

        let mut last_fs_emit = std::time::Instant::now();
        let mut new_since_emit = 0usize;

        for (idx, (path, media_type, mime_type, file_sz)) in discovered.into_iter().enumerate() {
            if cancel_flag.load(Ordering::Relaxed) {
                status.cancelled = true;
                break;
            }

            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();

            status.current_file = file_name.clone();
            status.current_media_type = media_type.to_string();

            // Check duplicate via fast fingerprint
            if req.skip_duplicates {
                if let Ok(fp) = media::compute_fast_fingerprint(&path) {
                    if existing_hashes.contains(&fp) {
                        status.skipped_duplicates += 1;
                        status.processed_files = idx + 1;
                        status.remaining_files = status.total_files.saturating_sub(status.processed_files);
                        status.copied_bytes = status.copied_bytes.saturating_add(file_sz);
                        emit_status(&status);
                        continue;
                    }
                    existing_hashes.insert(fp);
                }
            }

            // Determine capture date for folder naming (EXIF Taken -> file modified -> now)
            let (exif_opt, captured_at, _, _, _) = if media_type != "video" {
                media::parse_exif(&path)
            } else {
                (None, None, 1, 0, 0)
            };
            let dt = captured_at
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|d| d.with_timezone(&Utc))
                .or_else(|| {
                    fs::metadata(&path)
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .map(DateTime::<Utc>::from)
                })
                .unwrap_or_else(Utc::now);

            let y = dt.format("%Y").to_string();
            let m = dt.format("%m").to_string();
            let d = dt.format("%d").to_string();

            let date_dir = match req.folder_structure.as_str() {
                "album/YYYYMMDD" => dst_root.join(&album).join(format!("{}{}{}", y, m, d)),
                "album/YYYY/MM/DD" => dst_root.join(&album).join(&y).join(&m).join(&d),
                _ => dst_root.join(&y).join(&m).join(&d),
            };

            let type_bucket = match media_type {
                "raw" => "RAW",
                "video" => "Video",
                _ => "JPEG",
            };
            let target_dir = date_dir.join(type_bucket);

            if let Err(e) = fs::create_dir_all(&target_dir) {
                if status.errors.len() < 100 {
                    status.errors.push(format!("mkdir {:?}: {}", target_dir, e));
                }
                status.error_count += 1;
                status.processed_files = idx + 1;
                status.remaining_files = status.total_files.saturating_sub(status.processed_files);
                emit_status(&status);
                continue;
            }

            let mut dest_file = target_dir.join(&file_name);
            if dest_file.exists() {
                let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                dest_file = target_dir.join(format!(
                    "{}_{}.{}",
                    stem,
                    &Uuid::new_v4().to_string()[..6],
                    ext
                ));
            }

            status.current_dest_path = dest_file.to_string_lossy().to_string();
            emit_status(&status);

            if let Err(e) = fs::copy(&path, &dest_file) {
                if status.errors.len() < 100 {
                    status.errors.push(format!("copy {}: {}", file_name, e));
                }
                status.error_count += 1;
                status.processed_files = idx + 1;
                status.remaining_files = status.total_files.saturating_sub(status.processed_files);
                emit_status(&status);
                continue;
            }

            let had_exif_gps = exif_opt
                .as_ref()
                .map(|e| e.gps_lat.is_some() && e.gps_lon.is_some())
                .unwrap_or(false);
            if !had_exif_gps && fallback_loc.is_some() {
                status.geotagged_count += 1;
            }

            if let Some(ref fid) = target_folder_id {
                if let Err(e) = db.index_single_file(
                    fid,
                    &dest_file,
                    media_type,
                    mime_type,
                    fallback_loc.clone(),
                ) {
                    if status.errors.len() < 100 {
                        status.errors.push(format!("index {}: {}", file_name, e));
                    }
                    status.error_count += 1;
                } else {
                    new_since_emit += 1;
                }
            }

            status.copied_count += 1;
            status.copied_bytes = status.copied_bytes.saturating_add(file_sz);
            status.processed_files = idx + 1;
            status.remaining_files = status.total_files.saturating_sub(status.processed_files);
            status.recent_files.insert(0, file_name);
            if status.recent_files.len() > 25 {
                status.recent_files.truncate(25);
            }
            emit_status(&status);

            // Periodically notify UI so newly imported photos stream live while copying
            if target_folder_id.is_some()
                && (new_since_emit >= 10 || last_fs_emit.elapsed().as_millis() >= 2500)
            {
                new_since_emit = 0;
                last_fs_emit = std::time::Instant::now();
                let _ = app_bg.emit(
                    "library://fs-delta",
                    FsDeltaEvent {
                        event_type: "added".to_string(),
                        folder_id: target_folder_id.clone().unwrap_or_default(),
                        paths: Vec::new(),
                    },
                );
            }
        }

        if let Some(ref fid) = target_folder_id {
            if let Ok(conn) = db.conn.lock() {
                let _ = conn.execute(
                    "UPDATE library_folders SET last_scanned_at = ?1, status = 'active' WHERE id = ?2",
                    params![Utc::now().to_rfc3339(), fid],
                );
            }
            let _ = db.recompute_burst_groups(2000, 30_000, 50);
            let _ = app_bg.emit(
                "library://fs-delta",
                FsDeltaEvent {
                    event_type: "added".to_string(),
                    folder_id: fid.clone(),
                    paths: Vec::new(),
                },
            );
        }

        status.done = true;
        status.current_file = if status.cancelled {
            "Copy cancelled".to_string()
        } else {
            "Copy complete".to_string()
        };
        status.current_dest_path = String::new();
        status.remaining_files = if status.cancelled {
            status.total_files.saturating_sub(status.processed_files)
        } else {
            0
        };
        emit_status(&status);
        let _ = jid;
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
        total_files: 0,
        processed_files: 0,
        remaining_files: 0,
        copied_count: 0,
        skipped_duplicates: 0,
        geotagged_count: 0,
        error_count: 0,
        total_bytes: 0,
        copied_bytes: 0,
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

    let mut trashed_count = 0usize;
    let mut reclaimed_bytes = 0i64;
    let mut used_in_app_trash = 0usize;
    let mut used_os_recycle_bin = 0usize;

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
            let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
            let _ = conn.execute("DELETE FROM assets WHERE id = ?1", params![id]);
            trashed_count += 1;
            reclaimed_bytes += sz;
        }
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

    let mut purged = 0usize;
    for (id, fp) in rows {
        let _ = fs::remove_file(&fp);
        let conn = state.db.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM assets WHERE id = ?1", params![id]);
        purged += 1;
    }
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
