use crate::db::Database;
use crate::media;
use crate::models::FsDeltaEvent;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

pub struct WatcherPauseGuard {
    paused_count: Arc<AtomicUsize>,
}

impl Drop for WatcherPauseGuard {
    fn drop(&mut self) {
        self.paused_count.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct LibraryWatcher {
    watchers: Mutex<HashMap<String, RecommendedWatcher>>,
    paused_count: Arc<AtomicUsize>,
}

impl LibraryWatcher {
    pub fn new() -> Self {
        Self {
            watchers: Mutex::new(HashMap::new()),
            paused_count: Arc::new(AtomicUsize::new(0)),
        }
    }

    /// Temporarily suppress live watcher indexing while internal bulk file moves/imports/trash
    /// operations are active so the OS watcher never races against internal DB updates.
    pub fn pause_guard(&self) -> WatcherPauseGuard {
        self.paused_count.fetch_add(1, Ordering::SeqCst);
        WatcherPauseGuard {
            paused_count: Arc::clone(&self.paused_count),
        }
    }

    /// Start OS-native recursive folder monitoring (Windows ReadDirectoryChangesW, macOS FSEvents, Linux inotify).
    pub fn watch_folder(
        &self,
        app: AppHandle,
        db: Arc<Database>,
        folder_id: String,
        root_path: String,
        is_recursive: bool,
    ) -> Result<(), String> {
        let fid = folder_id.clone();
        let paused_flag = Arc::clone(&self.paused_count);
        let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            if paused_flag.load(Ordering::Relaxed) > 0 {
                return;
            }
            let Ok(event) = res else {
                return;
            };
            match event.kind {
                EventKind::Create(_)
                | EventKind::Modify(_)
                | EventKind::Remove(_)
                | EventKind::Any => {}
                _ => return,
            }

            let mut removed_paths: Vec<PathBuf> = Vec::new();
            let mut added_or_modified_paths: Vec<String> = Vec::new();

            for path in event.paths {
                if path.to_string_lossy().contains(".photoapp_trash") {
                    continue;
                }

                // Any Create/Modify/Rename/Remove event whose path no longer exists on disk
                // (including Recycle Bin deletes, moves out of folder, renames, or deleted subfolders!)
                if !path.exists() {
                    removed_paths.push(path);
                    continue;
                }

                // If a folder was moved or pasted into a watched library folder, index media files inside it.
                if path.is_dir() {
                    if matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_)) {
                        let walker = if is_recursive {
                            WalkDir::new(&path)
                        } else {
                            WalkDir::new(&path).max_depth(1)
                        };
                        for entry in walker.into_iter().filter_map(|e| e.ok()) {
                            let ep = entry.path();
                            if ep.is_file() {
                                if let Some((media_type, mime_type)) = media::classify_media(ep) {
                                    if let Ok(Some(_)) =
                                        db.index_single_file(&fid, ep, media_type, mime_type, None)
                                    {
                                        added_or_modified_paths
                                            .push(ep.to_string_lossy().to_string());
                                    }
                                }
                            }
                        }
                    }
                    continue;
                }

                // Standard created / modified / renamed-to media file
                if let Some((media_type, mime_type)) = media::classify_media(&path) {
                    if let Ok(Some(_)) =
                        db.index_single_file(&fid, &path, media_type, mime_type, None)
                    {
                        added_or_modified_paths.push(path.to_string_lossy().to_string());
                    }
                }
            }

            let removed_count = if !removed_paths.is_empty() {
                db.remove_assets_by_paths(&removed_paths).unwrap_or(0)
            } else {
                0
            };

            if removed_count > 0 || !added_or_modified_paths.is_empty() {
                let mut affected = added_or_modified_paths;
                if removed_count > 0 {
                    for p in &removed_paths {
                        affected.push(p.to_string_lossy().to_string());
                    }
                }
                let event_type = if removed_count > 0 && affected.len() == removed_paths.len() {
                    "deleted"
                } else if matches!(event.kind, EventKind::Create(_)) {
                    "added"
                } else {
                    "modified"
                };
                let _ = app.emit(
                    "library://fs-delta",
                    FsDeltaEvent {
                        event_type: event_type.to_string(),
                        folder_id: fid.clone(),
                        paths: affected,
                    },
                );
            }
        })
        .map_err(|e| e.to_string())?;

        let mode = if is_recursive {
            RecursiveMode::Recursive
        } else {
            RecursiveMode::NonRecursive
        };
        watcher
            .watch(&PathBuf::from(&root_path), mode)
            .map_err(|e| e.to_string())?;

        let mut map = self.watchers.lock().map_err(|e| e.to_string())?;
        map.insert(folder_id, watcher);
        Ok(())
    }

    pub fn unwatch_folder(&self, folder_id: &str) {
        if let Ok(mut map) = self.watchers.lock() {
            map.remove(folder_id);
        }
    }
}
