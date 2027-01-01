mod commands;
mod db;
mod media;
mod models;
mod watcher;

use commands::AppState;
use db::Database;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use tauri::{Emitter, Manager};
use watcher::LibraryWatcher;

fn resolve_data_dir(app: &tauri::App) -> PathBuf {
    // Support --portable mode (Section 6.1) adjacent to executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable.flag").exists()
                || std::env::args().any(|a| a == "--portable")
            {
                return dir.join("picasso_data");
            }
        }
    }
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| PathBuf::from("./picasso_data"))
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
                } else if variant == "preview" {
                    let direct_cache = state
                        .db
                        .cache_dir
                        .join("preview")
                        .join(format!("{}.jpg", asset_id));
                    if let Ok(bytes) = fs::read(&direct_cache) {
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
                }

                // Cache miss or video/original: query SQLite once, release lock immediately before any disk/decode work
                let asset_row: Result<(String, String, String, i32), _> = {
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
                        "SELECT file_path, media_type, mime_type, orientation FROM assets WHERE id = ?1",
                        rusqlite::params![&asset_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                };

                if let Ok((fp, media_type, mime_type, orientation)) = asset_row {
                    let is_browser_renderable = matches!(
                        mime_type.as_str(),
                        "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/bmp" | "image/avif"
                    );
                    let resolved: Option<(Vec<u8>, String, &'static str)> =
                        if media_type == "video" || variant == "original" {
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
                        } else if variant == "preview" && is_browser_renderable {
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
                                variant,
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
                        } else if variant == "preview" && media_type == "raw" && orientation <= 1 {
                            // Instant in-memory RAW embedded JPEG extraction (no blocking disk flush before responding!)
                            if let Some(jpeg_bytes) =
                                media::extract_embedded_jpeg_from_raw(std::path::Path::new(&fp))
                            {
                                let out_dir = state.db.cache_dir.join("preview");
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
            let data_dir = resolve_data_dir(app);
            let db = Arc::new(Database::open(&data_dir).expect("Failed to open SQLite catalog"));
            let watcher = Arc::new(LibraryWatcher::new());

            // Auto-start OS-native watchers for all previously added folders
            if let Ok(folders) = db.list_folders() {
                for f in folders {
                    if f.watch_enabled && f.status == "active" {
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

            // Quietly backfill any thumbnails still missing in thumbnails.db after initial UI load settles
            let db_backfill = Arc::clone(&db);
            let app_backfill = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let cancel = Arc::new(AtomicBool::new(false));
                let _ = db_backfill.backfill_missing_thumbnails(cancel, |asset_ids| {
                    let _ = app_backfill.emit("library://thumbs-updated", asset_ids);
                });
            });

            app.manage(AppState {
                db,
                watcher,
                scan_cancellations: Mutex::new(HashMap::new()),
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
            commands::imports_run,
            commands::assets_export_resize,
            commands::assets_batch_update,
            commands::assets_save_edit,
            commands::assets_shift_date,
            commands::assets_trash_preview,
            commands::assets_trash_execute,
            commands::trash_restore,
            commands::trash_empty,
            commands::assets_reveal,
            commands::assets_copy_to_folder,
            commands::stats_get,
            commands::external_program_launch,
            commands::maintenance_enforce_cache,
            commands::maintenance_backup_catalog,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Picasso Photo Manager");
}
