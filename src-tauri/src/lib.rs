mod cloud_backup;
mod commands;
mod db;
mod media;
mod models;
mod watcher;

use commands::AppState;
use db::Database;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use tauri::{Emitter, Manager};
use watcher::LibraryWatcher;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct BootstrapConfig {
    data_dir: Option<String>,
}

fn bootstrap_file_path(default_dir: &Path) -> PathBuf {
    default_dir.join("bootstrap.json")
}

pub fn read_bootstrap_data_dir(default_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(bootstrap_file_path(default_dir)).ok()?;
    let cfg: BootstrapConfig = serde_json::from_str(&raw).ok()?;
    cfg.data_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn write_bootstrap_data_dir(
    default_dir: &Path,
    custom_dir: Option<&str>,
) -> Result<(), String> {
    fs::create_dir_all(default_dir).map_err(|e| e.to_string())?;
    let path = bootstrap_file_path(default_dir);
    let cleaned = custom_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let cfg = BootstrapConfig { data_dir: cleaned };
    let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{}\n", json)).map_err(|e| e.to_string())?;
    Ok(())
}

fn resolve_default_data_dir(app: &tauri::App) -> (PathBuf, bool) {
    // Support --portable mode (Section 6.1) adjacent to executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable.flag").exists()
                || std::env::args().any(|a| a == "--portable")
            {
                return (dir.join("picasso_data"), true);
            }
        }
    }
    let dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| PathBuf::from("./picasso_data"));
    (dir, false)
}

fn resolve_data_dir(app: &tauri::App) -> (PathBuf, PathBuf, Option<String>, bool) {
    let (default_dir, is_portable) = resolve_default_data_dir(app);
    let configured = read_bootstrap_data_dir(&default_dir);
    if let Some(ref custom_str) = configured {
        let custom_path = PathBuf::from(custom_str);
        if fs::create_dir_all(&custom_path).is_ok() {
            return (custom_path, default_dir, configured, is_portable);
        }
    }
    (default_dir.clone(), default_dir, configured, is_portable)
}

/// Serve a video file using RFC 7233 HTTP 206 Partial Content Range streaming with a hard 2 MB chunk cap.
/// Prevents multi-GB OOM crashes when opening 4K MP4/MOV/MKV videos in WebView2 and enables instant seeking!
fn serve_video_range(
    file_path: &str,
    mime_type: &str,
    range_header: Option<&str>,
) -> Option<tauri::http::Response<Vec<u8>>> {
    let mut file = File::open(file_path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len == 0 {
        return None;
    }

    const MAX_CHUNK: u64 = 2 * 1024 * 1024; // 2 MB cap per Range response (zero OOM on multi-GB 4K videos!)

    if let Some(raw) = range_header.and_then(|h| h.strip_prefix("bytes=")) {
        let first_range = raw.split(',').next()?.trim();
        let (start_str, end_str) = first_range.split_once('-')?;
        let (start, end) = if start_str.is_empty() {
            // Suffix range: bytes=-SUFFIX (commonly used by <video> to fetch moov atom at EOF)
            let suffix: u64 = end_str.trim().parse().ok()?;
            let s = file_len.saturating_sub(suffix.min(MAX_CHUNK));
            (s, file_len - 1)
        } else {
            let s: u64 = start_str.trim().parse().ok()?;
            if s >= file_len {
                return tauri::http::Response::builder()
                    .status(416)
                    .header("Content-Range", format!("bytes */{}", file_len))
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Vec::new())
                    .ok();
            }
            let max_end = s.saturating_add(MAX_CHUNK - 1).min(file_len - 1);
            let e = if end_str.trim().is_empty() {
                max_end
            } else {
                end_str.trim().parse::<u64>().ok()?.min(max_end)
            };
            (s, e)
        };

        if start > end || end >= file_len {
            return tauri::http::Response::builder()
                .status(416)
                .header("Content-Range", format!("bytes */{}", file_len))
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .ok();
        }

        let chunk_len = (end - start + 1) as usize;
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut buf = vec![0u8; chunk_len];
        file.read_exact(&mut buf).ok()?;

        return tauri::http::Response::builder()
            .status(206)
            .header("Content-Type", mime_type)
            .header("Accept-Ranges", "bytes")
            .header("Content-Range", format!("bytes {}-{}/{}", start, end, file_len))
            .header("Content-Length", chunk_len.to_string())
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store")
            .body(buf)
            .ok();
    }

    // No Range header: serve whole file only if small (<= 8 MB), otherwise stream initial 2 MB 206 chunk
    if file_len <= 8 * 1024 * 1024 {
        let mut buf = Vec::with_capacity(file_len as usize);
        file.read_to_end(&mut buf).ok()?;
        tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", mime_type)
            .header("Accept-Ranges", "bytes")
            .header("Content-Length", buf.len().to_string())
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store")
            .body(buf)
            .ok()
    } else {
        let end = (MAX_CHUNK - 1).min(file_len - 1);
        let chunk_len = (end + 1) as usize;
        let mut buf = vec![0u8; chunk_len];
        file.read_exact(&mut buf).ok()?;
        tauri::http::Response::builder()
            .status(206)
            .header("Content-Type", mime_type)
            .header("Accept-Ranges", "bytes")
            .header("Content-Range", format!("bytes 0-{}/{}", end, file_len))
            .header("Content-Length", chunk_len.to_string())
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store")
            .body(buf)
            .ok()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("media", |ctx, req, responder| {
            // Async, non-blocking media protocol dispatched onto Rayon worker pool (never blocks Windows WebView2 UI thread!)
            let app = ctx.app_handle().clone();
            let raw_path = req.uri().path().to_string();
            let query = req.uri().query().unwrap_or("").to_string();
            let range_header = req
                .headers()
                .get("range")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());

            rayon::spawn(move || {
                let state = app.state::<AppState>();
                let asset_id_raw = raw_path
                    .strip_prefix("/asset/")
                    .or_else(|| raw_path.strip_prefix("asset/"))
                    .unwrap_or("");
                let asset_id = urlencoding::decode(asset_id_raw)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| asset_id_raw.to_string());
                let variant = query
                    .split('&')
                    .find_map(|kv| kv.strip_prefix("variant="))
                    .unwrap_or("thumb");

                // FAST PATH 1 (Zero catalog DB lock!): Serve 320px thumbnails straight from single-file thumbnails.db!
                // Self-healing: validate JPEG structure (<0.01ms) so any truncated blob from earlier scans is regenerated automatically.
                if variant == "thumb" {
                    if let Some(bytes) = state.db.get_thumb_blob(&asset_id) {
                        if media::is_valid_jpeg_structure(&bytes) {
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", "image/jpeg")
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "public, max-age=31536000, immutable")
                                .body(bytes)
                                .unwrap();
                            responder.respond(resp);
                            return;
                        }
                    }
                } else if variant == "preview" || variant == "actual_raw" {
                    let sub_dir = if variant == "actual_raw" {
                        "actual_raw"
                    } else {
                        "preview_hq"
                    };
                    let direct_cache = state
                        .db
                        .cache_dir
                        .join(sub_dir)
                        .join(format!("{}.jpg", asset_id));
                    if let Ok(bytes) = fs::read(&direct_cache) {
                        if media::is_valid_browser_jpeg(&bytes).is_some() {
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", "image/jpeg")
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "public, max-age=31536000, immutable")
                                .body(bytes)
                                .unwrap();
                            responder.respond(resp);
                            return;
                        }
                    }
                }

                // Cache miss or video/original: query SQLite once, release lock immediately before any disk/decode work
                let asset_row: Result<(String, String, String, i32, i32, i32), _> = {
                    let Ok(conn) = state.db.conn.lock() else {
                        let resp = tauri::http::Response::builder()
                            .status(503)
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Cache-Control", "no-store")
                            .body(Vec::new())
                            .unwrap();
                        responder.respond(resp);
                        return;
                    };
                    conn.query_row(
                        "SELECT file_path, media_type, mime_type, orientation, width, height FROM assets WHERE id = ?1",
                        rusqlite::params![&asset_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                    )
                };

                if let Ok((fp, media_type, mime_type, orientation, asset_w, asset_h)) = asset_row {
                    // VIDEO STREAMING PATH: HTTP 206 Range streaming (2 MB chunk cap) — NEVER fs::read() an entire video!
                    if media_type == "video" && variant == "original" {
                        if let Some(resp) = serve_video_range(&fp, &mime_type, range_header.as_deref()) {
                            responder.respond(resp);
                            return;
                        }
                        if let Ok(resp) = tauri::http::Response::builder()
                            .status(404)
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Cache-Control", "no-store")
                            .body(Vec::new())
                        {
                            responder.respond(resp);
                        }
                        return;
                    }

                    // VIDEO THUMBNAIL / POSTER PATH: extract JPEG frame thumbnail (never send raw video bytes as image!)
                    if media_type == "video" {
                        if let Some(thumb_bytes) =
                            media::generate_video_thumb_jpeg_bytes(std::path::Path::new(&fp), 320)
                        {
                            state.db.put_thumb_blob(&asset_id, &thumb_bytes);
                            if let Ok(resp) = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", "image/jpeg")
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "public, max-age=86400")
                                .body(thumb_bytes)
                            {
                                responder.respond(resp);
                                return;
                            }
                        }
                        if let Ok(resp) = tauri::http::Response::builder()
                            .status(404)
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Cache-Control", "no-store")
                            .body(Vec::new())
                        {
                            responder.respond(resp);
                        }
                        return;
                    }

                    let is_browser_renderable = matches!(
                        mime_type.as_str(),
                        "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/bmp" | "image/avif"
                    );
                    let resolved: Option<(Vec<u8>, String, &'static str)> =
                        if variant == "original" {
                            fs::read(&fp)
                                .ok()
                                .filter(|b| !b.is_empty())
                                .map(|b| (b, mime_type, "public, max-age=86400"))
                        } else if variant == "thumb" {
                            // On-demand fast thumb generation (embedded EXIF/RAW -> magic-byte decode + AVX2 -> OS codec fallback)
                            match media::generate_thumb_jpeg_bytes(
                                std::path::Path::new(&fp),
                                &media_type,
                                orientation,
                            ) {
                                Ok((thumb_bytes, _, _, _)) if !thumb_bytes.is_empty() => {
                                    state.db.put_thumb_blob(&asset_id, &thumb_bytes);
                                    Some((
                                        thumb_bytes,
                                        "image/jpeg".to_string(),
                                        "public, max-age=86400",
                                    ))
                                }
                                _ if is_browser_renderable => {
                                    let small_enough = fs::metadata(&fp)
                                        .map(|m| m.len() <= 15 * 1024 * 1024)
                                        .unwrap_or(false);
                                    if small_enough {
                                        fs::read(&fp)
                                            .ok()
                                            .filter(|b| !b.is_empty())
                                            .map(|b| (b, mime_type, "public, max-age=3600"))
                                    } else {
                                        None
                                    }
                                }
                                _ => None,
                            }
                        } else if (variant == "preview" || variant == "actual_raw") && is_browser_renderable {
                            // FastStone-speed ZERO-COPY path: serve standard JPEGs/PNGs/WebPs (<= 25 MB) directly
                            // to WebView2's native libjpeg-turbo SIMD decoder (zero Rust decode/resize/re-encode!)
                            let direct_ok = fs::metadata(&fp)
                                .map(|m| m.len() <= 25 * 1024 * 1024)
                                .unwrap_or(false);
                            if direct_ok {
                                fs::read(&fp)
                                    .ok()
                                    .filter(|b| !b.is_empty())
                                    .map(|b| (b, mime_type, "public, max-age=31536000, immutable"))
                            } else if let Ok((cached, _, _, _)) = media::ensure_derivative(
                                std::path::Path::new(&fp),
                                &media_type,
                                orientation,
                                &state.db.cache_dir,
                                &asset_id,
                                "preview",
                            ) {
                                fs::read(cached)
                                    .ok()
                                    .filter(|b| !b.is_empty())
                                    .map(|b| (b, "image/jpeg".to_string(), "public, max-age=86400"))
                            } else {
                                fs::read(&fp)
                                    .ok()
                                    .filter(|b| !b.is_empty())
                                    .map(|b| (b, mime_type, "public, max-age=3600"))
                            }
                        } else if variant == "preview" && media_type == "raw" {
                            // FastStone-style instant embedded-JPEG preview pipeline:
                            // Seeks directly to the highest pixel-resolution SOF0/1/2 embedded JPEG
                            // (JpgFromRaw / CR3 Track 1 / RAF / PreviewImage — never SOF3 sensor tiles)
                            // with zero slow RAW demosaicing subprocesses and zero 2048px downscaling!
                            if let Some((jpeg_bytes, _, _)) = media::resolve_high_res_preview_jpeg(
                                std::path::Path::new(&fp),
                                &media_type,
                                orientation,
                                asset_w,
                                asset_h,
                            ) {
                                let out_dir = state.db.cache_dir.join("preview_hq");
                                let out_path = out_dir.join(format!("{}.jpg", asset_id));
                                let bg_bytes = jpeg_bytes.clone();
                                std::thread::spawn(move || {
                                    if fs::create_dir_all(&out_dir).is_ok() {
                                        let _ = fs::write(&out_path, bg_bytes);
                                    }
                                });
                                Some((
                                    jpeg_bytes,
                                    "image/jpeg".to_string(),
                                    "public, max-age=31536000, immutable",
                                ))
                            } else {
                                None
                            }
                        } else if variant == "actual_raw" && media_type == "raw" {
                            // On-demand actual RAW sensor decode (triggered by pressing `A` in full-screen viewer):
                            // Demosaics full native sensor data via WIC / sips / LibRaw / ImageMagick / ffmpeg,
                            // falling back cleanly to the embedded preview if no OS/CLI RAW decoder is installed.
                            let decoded = media::decode_raw_full_resolution_jpeg(
                                std::path::Path::new(&fp),
                                orientation,
                            )
                            .or_else(|| {
                                media::resolve_high_res_preview_jpeg(
                                    std::path::Path::new(&fp),
                                    &media_type,
                                    orientation,
                                    asset_w,
                                    asset_h,
                                )
                            });
                            if let Some((jpeg_bytes, _, _)) = decoded {
                                let out_dir = state.db.cache_dir.join("actual_raw");
                                let out_path = out_dir.join(format!("{}.jpg", asset_id));
                                let bg_bytes = jpeg_bytes.clone();
                                std::thread::spawn(move || {
                                    if fs::create_dir_all(&out_dir).is_ok() {
                                        let _ = fs::write(&out_path, bg_bytes);
                                    }
                                });
                                Some((
                                    jpeg_bytes,
                                    "image/jpeg".to_string(),
                                    "public, max-age=31536000, immutable",
                                ))
                            } else {
                                None
                            }
                        } else if let Ok((cached, _, _, _)) = media::ensure_derivative(
                            std::path::Path::new(&fp),
                            &media_type,
                            orientation,
                            &state.db.cache_dir,
                            &asset_id,
                            variant,
                        ) {
                            fs::read(cached)
                                .ok()
                                .filter(|b| !b.is_empty())
                                .map(|b| (b, "image/jpeg".to_string(), "public, max-age=86400"))
                        } else {
                            None
                        };

                    if let Some((bytes, content_type, cache_ctl)) = resolved {
                        if let Ok(resp) = tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", content_type)
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Cache-Control", cache_ctl)
                            .body(bytes)
                        {
                            responder.respond(resp);
                            return;
                        }
                    }
                }

                if let Ok(resp) = tauri::http::Response::builder()
                    .status(404)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Cache-Control", "no-store")
                    .body(Vec::new())
                {
                    responder.respond(resp);
                }
            });
        })
        .setup(|app| {
            let (data_dir, default_data_dir, configured_data_dir, is_portable) =
                resolve_data_dir(app);
            let db = Arc::new(Database::open(&data_dir).expect("Failed to open SQLite catalog"));
            let watcher = Arc::new(LibraryWatcher::new());

            // Apply persisted window theme immediately and open main window maximized by default
            let initial_theme = db
                .load_user_settings()
                .theme
                .unwrap_or_else(|| "neutral".to_string());
            if let Some(win) = app.get_webview_window("main") {
                commands::apply_native_window_theme(&win, &initial_theme);
                let _ = win.maximize();
            }

            // Auto-start OS-native watchers for all previously added online folders
            if let Ok(folders) = db.list_folders() {
                for f in folders {
                    if f.watch_enabled && f.status != "offline" {
                        let _ = watcher.watch_folder(
                            app.handle().clone(),
                            Arc::clone(&db),
                            f.id,
                            f.root_path,
                            f.is_recursive,
                        );
                    }
                }
            }

            // Immediately reconcile removed files on startup + quietly backfill durations, thumbs & visual index
            let db_backfill = Arc::clone(&db);
            let app_backfill = app.handle().clone();
            std::thread::spawn(move || {
                if let Ok(pruned) = db_backfill.reconcile_removed_files() {
                    if pruned > 0 {
                        let _ = app_backfill.emit(
                            "library://fs-delta",
                            crate::models::FsDeltaEvent {
                                event_type: "deleted".to_string(),
                                folder_id: String::new(),
                                paths: Vec::new(),
                            },
                        );
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(2));
                if db_backfill.backfill_missing_video_durations() > 0 {
                    let _ = app_backfill.emit(
                        "library://fs-delta",
                        crate::models::FsDeltaEvent {
                            event_type: "modified".to_string(),
                            folder_id: String::new(),
                            paths: Vec::new(),
                        },
                    );
                }
                let cancel = Arc::new(AtomicBool::new(false));
                let _ = db_backfill.backfill_missing_thumbnails(cancel, |asset_ids| {
                    let _ = app_backfill.emit("library://thumbs-updated", asset_ids);
                });
                if db_backfill.backfill_visual_index(4000) > 0 {
                    let _ = app_backfill.emit(
                        "library://fs-delta",
                        crate::models::FsDeltaEvent {
                            event_type: "modified".to_string(),
                            folder_id: String::new(),
                            paths: Vec::new(),
                        },
                    );
                }
            });

            // Detect any JPEG/RAW/media file passed via OS "Open With" or command-line argument
            let startup_open_file = std::env::args().skip(1).find_map(|arg| {
                if arg.starts_with('-') {
                    return None;
                }
                let p = PathBuf::from(&arg);
                if p.is_file() && media::classify_media(&p).is_some() {
                    Some(p.to_string_lossy().to_string())
                } else {
                    None
                }
            });

            app.manage(AppState {
                db,
                watcher,
                scan_cancellations: Mutex::new(HashMap::new()),
                import_cancellations: Mutex::new(HashMap::new()),
                active_import_status: Arc::new(Mutex::new(None)),
                default_data_dir,
                is_portable,
                pending_data_dir: Mutex::new(configured_data_dir),
                startup_open_file: Mutex::new(startup_open_file),
                oauth_cancellation: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::folders_list,
            commands::folders_add,
            commands::folders_remove,
            commands::folders_rescan,
            commands::folders_cancel_scan,
            commands::assets_query,
            commands::assets_open_file,
            commands::imports_run,
            commands::imports_detect_camera_cards,
            commands::imports_preview_source,
            commands::imports_check_destination,
            commands::imports_start,
            commands::imports_cancel,
            commands::imports_get_status,
            commands::assets_export_resize,
            commands::assets_batch_update,
            commands::assets_save_edit,
            commands::assets_shift_date,
            commands::assets_trash_preview,
            commands::assets_trash_execute,
            commands::trash_restore,
            commands::trash_empty,
            commands::assets_reveal,
            commands::folder_open_in_explorer,
            commands::assets_copy_to_folder,
            commands::stats_get,
            commands::system_storage_get,
            commands::external_program_launch,
            commands::maintenance_enforce_cache,
            commands::maintenance_backup_catalog,
            commands::settings_get_storage_config,
            commands::settings_set_data_dir,
            commands::settings_load_user_settings,
            commands::settings_save_user_settings,
            commands::app_restart,
            commands::app_take_startup_file,
            commands::backup_get_config,
            commands::backup_update_config,
            commands::backup_import_google_oauth_json,
            commands::backup_start_google_oauth,
            commands::backup_cancel_google_oauth,
            commands::backup_disconnect_provider,
            commands::backup_test_connection,
            commands::backup_assets,
            commands::backup_open_url,
            commands::subjects_get_thumb_bytes,
            commands::subjects_save_batch,
            commands::faces_get_image_bytes,
            commands::people_list,
            commands::faces_save_asset_results,
            commands::people_rename,
            commands::people_merge,
            commands::faces_reset_scans,
            commands::species_get_image_bytes,
            commands::species_save_batch,
            commands::species_reset_scans,
            commands::quality_get_image_bytes,
            commands::quality_save_batch,
            commands::quality_reset_scans,
            commands::window_apply_theme,
            commands::people_set_hidden,
            commands::people_export_xmp,
            commands::assets_find_similar,
            commands::assets_backfill_visual_index,
            commands::assets_batch_update_metadata,
            commands::assets_preview_batch_rename,
            commands::assets_execute_batch_rename,
            commands::assets_undo_batch_rename,
            commands::library_takeout_repair,
            commands::library_resort_folder,
            commands::library_merge_drives,
            commands::archive_health_summary,
            commands::archive_health_scrub,
            commands::archive_restore_from_backup,
            commands::library_reconcile_missing,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Picasso Photo Manager");
}
