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

    /// Temporarily suppress live watcher indexing while bulk Camera Import copying is active
    /// so destination HDD/SSD writes never contend with per-chunk ReadDirectoryChangesW scans.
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
            let event_type = match event.kind {
                EventKind::Create(_) => "added",
                EventKind::Modify(_) => "modified",
                EventKind::Remove(_) => "deleted",
                _ => return,
            };

            let mut affected_paths = Vec::new();
            for path in event.paths {
                if let Some((media_type, mime_type)) = media::classify_media(&path) {
                    if event_type == "deleted" {
                        if let Ok(conn) = db.conn.lock() {
                            let _ = conn.execute(
                                "DELETE FROM assets WHERE file_path = ?1",
                                rusqlite::params![path.to_string_lossy().to_string()],
                            );
                        }
                    } else if path.exists() {
                        let _ = db.index_single_file(&fid, &path, media_type, mime_type, None);
                    }
                    affected_paths.push(path.to_string_lossy().to_string());
                }
            }

            if !affected_paths.is_empty() {
                let _ = app.emit(
                    "library://fs-delta",
                    FsDeltaEvent {
                        event_type: event_type.to_string(),
                        folder_id: fid.clone(),
                        paths: affected_paths,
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
