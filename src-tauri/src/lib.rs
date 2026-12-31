mod commands;
mod db;
mod media;
mod models;
mod watcher;

use commands::AppState;
use db::Database;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::Manager;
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
        .register_uri_scheme_protocol("media", |ctx, req| {
            // Custom zero-copy local media://asset/{id}?variant=thumb|preview|original protocol (Section 8.1)
            let app = ctx.app_handle();
            let state = app.state::<AppState>();
            let uri = req.uri().to_string();
            let path_part = uri
                .strip_prefix("media://localhost/asset/")
                .or_else(|| uri.strip_prefix("media://asset/"))
                .unwrap_or("");
            let (asset_id, query) = path_part.split_once('?').unwrap_or((path_part, ""));
            let variant = query
                .split('&')
                .find_map(|kv| kv.strip_prefix("variant="))
                .unwrap_or("thumb");

            let asset_row: Result<(String, String, String, i32), _> = {
                let Ok(conn) = state.db.conn.lock() else {
                    return tauri::http::Response::builder()
                        .status(500)
                        .body(Vec::new())
                        .unwrap();
                };
                conn.query_row(
                    "SELECT file_path, media_type, mime_type, orientation FROM assets WHERE id = ?1",
                    rusqlite::params![asset_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
            };

            if let Ok((fp, media_type, mime_type, orientation)) = asset_row {
                let (bytes, content_type) = if media_type == "video" || variant == "original" {
                    (fs::read(&fp).unwrap_or_default(), mime_type)
                } else if let Ok((cached, _, _, _)) = media::ensure_derivative(
                    std::path::Path::new(&fp),
                    &media_type,
                    orientation,
                    &state.db.cache_dir,
                    asset_id,
                    variant,
                ) {
                    (fs::read(cached).unwrap_or_default(), "image/jpeg".to_string())
                } else {
                    (fs::read(&fp).unwrap_or_default(), mime_type)
                };

                return tauri::http::Response::builder()
                    .status(200)
                    .header("Content-Type", content_type)
                    .header("Cache-Control", "public, max-age=86400")
                    .body(bytes)
                    .unwrap();
            }

            tauri::http::Response::builder()
                .status(404)
                .body(Vec::new())
                .unwrap()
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

            app.manage(AppState { db, watcher });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::folders_list,
            commands::folders_add,
            commands::folders_remove,
            commands::folders_rescan,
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
