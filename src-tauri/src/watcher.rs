use crate::db::Database;
use crate::media;
use crate::models::FsDeltaEvent;
use notify::{
    event::{CreateKind, ModifyKind, RenameMode},
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::Duration;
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
    /// All DB/disk processing runs asynchronously on a coalescing background worker thread so the OS
    /// watcher callback returns in <1µs, never blocks UI/thumbnails, and never recurses on folder mtime updates.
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
        let (tx, rx) = mpsc::channel::<Event>();

        // Dedicated coalescing worker thread: drains bursts over 180ms and exits automatically when watcher is dropped
        std::thread::spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut batch = vec![first];
                // Coalesce rapid event bursts (e.g. deleting/copying 500 files at once in Explorer)
                while let Ok(more) = rx.recv_timeout(Duration::from_millis(180)) {
                    batch.push(more);
                    if batch.len() >= 2000 {
                        break;
                    }
                }
                if paused_flag.load(Ordering::Relaxed) > 0 {
                    continue;
                }

                let mut removed_paths: Vec<PathBuf> = Vec::new();
                let mut upsert_files: Vec<PathBuf> = Vec::new();
                let mut new_folders: Vec<PathBuf> = Vec::new();

                for event in batch {
                    let is_new_or_renamed_folder = matches!(
                        event.kind,
                        EventKind::Create(CreateKind::Folder)
                            | EventKind::Modify(ModifyKind::Name(
                                RenameMode::To | RenameMode::Both
                            ))
                    );

                    for path in event.paths {
                        if path.to_string_lossy().contains(".photoapp_trash") {
                            continue;
                        }
                        if !path.exists() {
                            // Skip known non-media file extensions in O(1) (temp files, .db, .ini, .xmp, etc.)
                            if path.extension().is_some() && media::classify_media(&path).is_none() {
                                continue;
                            }
                            removed_paths.push(path);
                        } else if path.is_dir() {
                            // CRITICAL: NEVER walk directories on generic `Modify(Metadata/Data/Any)` events!
                            // Only walk brand-new or renamed-in folders.
                            if is_new_or_renamed_folder {
                                new_folders.push(path);
                            }
                        } else if media::classify_media(&path).is_some() {
                            upsert_files.push(path);
                        }
                    }
                }

                // Deduplicate paths before touching SQLite
                removed_paths.sort();
                removed_paths.dedup();
                upsert_files.sort();
                upsert_files.dedup();
                new_folders.sort();
                new_folders.dedup();

                let mut added_or_modified_paths: Vec<String> = Vec::new();

                for dir in new_folders {
                    let walker = if is_recursive {
                        WalkDir::new(&dir)
                    } else {
                        WalkDir::new(&dir).max_depth(1)
                    };
                    for entry in walker.into_iter().filter_map(|e| e.ok()) {
                        let ep = entry.path();
                        if ep.is_file() {
                            if let Some((media_type, mime_type)) = media::classify_media(ep) {
                                if let Ok(Some(_)) =
                                    db.index_single_file(&fid, ep, media_type, mime_type, None)
                                {
                                    added_or_modified_paths.push(ep.to_string_lossy().to_string());
                                }
                            }
                        }
                    }
                }

                for path in upsert_files {
                    if let Some((media_type, mime_type)) = media::classify_media(&path) {
                        if let Ok(Some(_)) =
                            db.index_single_file(&fid, &path, media_type, mime_type, None)
                        {
                            added_or_modified_paths.push(path.to_string_lossy().to_string());
                        }
                    }
                }

                let removed_count = if !removed_paths.is_empty() {
                    db.remove_assets_by_paths(Some(&fid), &removed_paths)
                        .unwrap_or(0)
                } else {
                    0
                };

                if removed_count > 0 || !added_or_modified_paths.is_empty() {
                    let event_type = if removed_count > 0 && added_or_modified_paths.is_empty() {
                        "deleted"
                    } else {
                        "modified"
                    };
                    let _ = app.emit(
                        "library://fs-delta",
                        FsDeltaEvent {
                            event_type: event_type.to_string(),
                            folder_id: fid.clone(),
                            paths: added_or_modified_paths,
                        },
                    );
                }
            }
        });

        let cb_paused = Arc::clone(&self.paused_count);
        let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            if cb_paused.load(Ordering::Relaxed) > 0 {
                return;
            }
            let Ok(event) = res else {
                return;
            };
            match event.kind {
                EventKind::Create(_)
                | EventKind::Modify(_)
                | EventKind::Remove(_)
                | EventKind::Any => {
                    let _ = tx.send(event);
                }
                _ => {}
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
