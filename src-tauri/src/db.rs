use crate::media;
use crate::models::*;
use chrono::{DateTime, Utc};
use rayon::prelude::*;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex,
};
use uuid::Uuid;
use walkdir::WalkDir;

static RECONCILE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

pub struct Database {
    pub conn: Mutex<Connection>,
    pub thumb_conn: Mutex<Connection>,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub thumb_db_path: PathBuf,
    pub settings_path: PathBuf,
    pub cache_dir: PathBuf,
    pub trash_dir: PathBuf,
}

pub struct FolderRegistration {
    pub folder: LibraryFolder,
    pub reused_existing: bool,
    pub absorbed_folder_ids: Vec<String>,
}

/// Normalize Windows (`\`, `\\?\`) and POSIX (`/`) paths for reliable cross-platform matching.
pub fn normalize_path_key(raw: &str) -> String {
    let mut trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let unc_stripped: String;
    if let Some(rest) = trimmed
        .strip_prefix("\\\\?\\UNC\\")
        .or_else(|| trimmed.strip_prefix("//?/UNC/"))
    {
        unc_stripped = format!("\\\\{}", rest);
        trimmed = &unc_stripped;
    } else if let Some(rest) = trimmed
        .strip_prefix("\\\\?\\")
        .or_else(|| trimmed.strip_prefix("//?/"))
    {
        trimmed = rest;
    }
    let is_unc = trimmed.starts_with("\\\\") || trimmed.starts_with("//");
    let mut s = trimmed.replace('\\', "/");
    while s.contains("//") {
        s = s.replace("//", "/");
    }
    if is_unc {
        s = format!("/{}", s);
    }
    let is_drive_root = s.len() == 3
        && s.as_bytes()[0].is_ascii_alphabetic()
        && s.as_bytes()[1] == b':'
        && s.as_bytes()[2] == b'/';
    if s.len() > 1 && !is_drive_root {
        while s.ends_with('/') {
            s.pop();
        }
    }
    let is_win = (s.len() >= 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.as_bytes()[1] == b':')
        || s.starts_with("//");
    if is_win {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

pub fn is_same_or_descendant_path(candidate: &str, ancestor: &str) -> bool {
    let c = normalize_path_key(candidate);
    let a = normalize_path_key(ancestor);
    if c.is_empty() || a.is_empty() {
        return false;
    }
    if c == a {
        return true;
    }
    let prefix = if a.ends_with('/') { a } else { format!("{}/", a) };
    c.starts_with(&prefix)
}

pub fn is_strict_descendant_path(candidate: &str, ancestor: &str) -> bool {
    let c = normalize_path_key(candidate);
    let a = normalize_path_key(ancestor);
    !c.is_empty() && !a.is_empty() && c != a && is_same_or_descendant_path(&c, &a)
}

struct PreparedAsset {
    id: String,
    file_path: String,
    file_name: String,
    mime_type: String,
    media_type: String,
    is_embedded_jpeg_fallback: bool,
    duration_ms: Option<i64>,
    file_size_bytes: i64,
    sha256_hash: String,
    perceptual_hash: Option<String>,
    dominant_color: Option<String>,
    is_screenshot: bool,
    width: i32,
    height: i32,
    orientation: i32,
    captured_at: Option<String>,
    file_created_at: Option<String>,
    file_modified_at: Option<String>,
    effective_date: String,
    effective_date_source: String,
    location_lat: Option<f64>,
    location_lon: Option<f64>,
    location_source: Option<String>,
    exif: Option<AssetExif>,
    thumb_bytes: Option<Vec<u8>>,
}

impl Database {
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(app_data_dir).map_err(|e| e.to_string())?;
        let data_dir = app_data_dir.to_path_buf();
        let db_path = app_data_dir.join("picasso_catalog.db");
        let thumb_db_path = app_data_dir.join("thumbnails.db");
        let settings_path = app_data_dir.join("settings.json");
        let cache_dir = app_data_dir.join("derivatives_cache");
        let trash_dir = app_data_dir.join("in_app_trash");
        fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
        fs::create_dir_all(&trash_dir).map_err(|e| e.to_string())?;
        if !settings_path.exists() {
            let _ = fs::write(&settings_path, "{}\n");
        }

        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA cache_size = -32000;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|e| e.to_string())?;

        // Separate single-file SQLite blob store for thumbnails (64 MB RAM page cache for <0.05ms instant serving)
        let thumb_conn = Connection::open(&thumb_db_path).map_err(|e| e.to_string())?;
        thumb_conn
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = OFF;
                 PRAGMA busy_timeout = 5000;
                 PRAGMA cache_size = -64000;
                 CREATE TABLE IF NOT EXISTS thumbs (
                     asset_id TEXT PRIMARY KEY,
                     jpeg_blob BLOB NOT NULL,
                     updated_at INTEGER NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS idx_thumbs_updated ON thumbs(updated_at);",
            )
            .map_err(|e| e.to_string())?;

        let db = Self {
            conn: Mutex::new(conn),
            thumb_conn: Mutex::new(thumb_conn),
            data_dir,
            db_path,
            thumb_db_path,
            settings_path,
            cache_dir,
            trash_dir,
        };
        db.init_schema()?;
        Ok(db)
    }

    pub fn get_thumb_blob(&self, asset_id: &str) -> Option<Vec<u8>> {
        let conn = self.thumb_conn.lock().ok()?;
        conn.query_row(
            "SELECT jpeg_blob FROM thumbs WHERE asset_id = ?1",
            params![asset_id],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn put_thumb_blob(&self, asset_id: &str, bytes: &[u8]) {
        if let Ok(conn) = self.thumb_conn.lock() {
            let now = Utc::now().timestamp();
            let _ = conn.execute(
                "INSERT OR REPLACE INTO thumbs (asset_id, jpeg_blob, updated_at) VALUES (?1, ?2, ?3)",
                params![asset_id, bytes, now],
            );
        }
    }

    pub fn put_thumb_batch(&self, items: &[(String, Vec<u8>)]) {
        if items.is_empty() {
            return;
        }
        if let Ok(mut conn) = self.thumb_conn.lock() {
            if let Ok(tx) = conn.transaction() {
                let now = Utc::now().timestamp();
                if let Ok(mut stmt) = tx.prepare_cached(
                    "INSERT OR REPLACE INTO thumbs (asset_id, jpeg_blob, updated_at) VALUES (?1, ?2, ?3)",
                ) {
                    for (id, bytes) in items {
                        let _ = stmt.execute(params![id, bytes, now]);
                    }
                }
                let _ = tx.commit();
            }
        }
    }

    pub fn get_existing_thumb_ids(&self) -> HashSet<String> {
        let Ok(conn) = self.thumb_conn.lock() else {
            return HashSet::new();
        };
        let Ok(mut stmt) = conn.prepare("SELECT asset_id FROM thumbs") else {
            return HashSet::new();
        };
        let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
            return HashSet::new();
        };
        rows.filter_map(|r| r.ok()).collect()
    }

    /// Resolve effective capture date cleanly:
    /// 1. EXIF DateTimeOriginal / DateTimeDigitized / DateTime
    /// 2. Earliest of file_created_at and file_modified_at (prevents files copied onto a new disk in 2026
    ///    from losing their original modified year!)
    /// 3. Fallback to Utc::now()
    fn resolve_effective_date(
        captured_at: &Option<String>,
        file_created_at: &Option<String>,
        file_modified_at: &Option<String>,
    ) -> (String, String) {
        if let Some(c) = captured_at {
            return (c.clone(), "exif".to_string());
        }
        match (file_created_at, file_modified_at) {
            (Some(cr), Some(m)) => {
                if m < cr {
                    (m.clone(), "modified".to_string())
                } else {
                    (cr.clone(), "created".to_string())
                }
            }
            (None, Some(m)) => (m.clone(), "modified".to_string()),
            (Some(cr), None) => (cr.clone(), "created".to_string()),
            (None, None) => (Utc::now().to_rfc3339(), "modified".to_string()),
        }
    }

    /// Quietly backfill total playtime (`duration_ms`) for already-indexed videos missing duration.
    /// Uses fast seek-only pure-Rust MP4/MOV atom parsing (<0.5ms per file) with ffprobe fallback.
    pub fn backfill_missing_video_durations(&self) -> usize {
        let missing: Vec<(String, PathBuf)> = {
            let Ok(conn) = self.conn.lock() else {
                return 0;
            };
            let Ok(mut stmt) = conn.prepare(
                "SELECT id, file_path
                 FROM assets
                 WHERE is_trashed = 0 AND media_type = 'video' AND (duration_ms IS NULL OR duration_ms <= 0)",
            ) else {
                return 0;
            };
            let Ok(rows) = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, PathBuf::from(r.get::<_, String>(1)?)))
            }) else {
                return 0;
            };
            rows.filter_map(|r| r.ok()).collect()
        };

        if missing.is_empty() {
            return 0;
        }

        let resolved: Vec<(String, i64)> = missing
            .into_iter()
            .filter_map(|(id, path)| {
                if !path.exists() {
                    return None;
                }
                media::parse_video_duration_ms(&path).map(|ms| (id, ms))
            })
            .collect();

        if resolved.is_empty() {
            return 0;
        }

        if let Ok(mut conn) = self.conn.lock() {
            if let Ok(tx) = conn.transaction() {
                if let Ok(mut stmt) =
                    tx.prepare_cached("UPDATE assets SET duration_ms = ?1 WHERE id = ?2")
                {
                    for (id, ms) in &resolved {
                        let _ = stmt.execute(params![ms, id]);
                    }
                }
                let _ = tx.commit();
            }
        }

        resolved.len()
    }

    /// Quietly backfill thumbnails for any already-indexed assets (including videos) missing from `thumbnails.db`
    /// (e.g., if the app was closed during Phase 2 or a previous scan skipped them).
    pub fn backfill_missing_thumbnails<F>(
        &self,
        cancel_flag: Arc<AtomicBool>,
        on_batch_done: F,
    ) -> usize
    where
        F: Fn(Vec<String>) + Send + Sync,
    {
        let existing_thumbs = self.get_existing_thumb_ids();
        let missing: Vec<(String, PathBuf, String, i32)> = {
            let Ok(conn) = self.conn.lock() else {
                return 0;
            };
            let Ok(mut stmt) = conn.prepare(
                "SELECT id, file_path, media_type, orientation
                 FROM assets
                 WHERE is_trashed = 0
                 ORDER BY CASE WHEN media_type = 'video' THEN 0 ELSE 1 END,
                          COALESCE(effective_date_override, effective_date) DESC",
            ) else {
                return 0;
            };
            let Ok(rows) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i32>(3)?,
                ))
            }) else {
                return 0;
            };
            rows.filter_map(|r| r.ok())
                .filter(|(id, _, _, _)| !existing_thumbs.contains(id))
                .map(|(id, fp, mt, orient)| (id, PathBuf::from(fp), mt, orient))
                .collect()
        };

        if missing.is_empty() {
            return 0;
        }

        // Keep startup backfill gentle (max 2 threads) so interactive browsing & media:// always have priority
        let thread_count = std::thread::available_parallelism()
            .map(|n| (n.get() / 4).clamp(1, 2))
            .unwrap_or(2);
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(thread_count)
            .build()
            .ok();

        let mut total_generated = 0usize;
        for batch in missing.chunks(40) {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            let compute_batch = || {
                batch
                    .par_iter()
                    .filter_map(|(asset_id, path, mtype, orient)| {
                        if cancel_flag.load(Ordering::Relaxed) || !path.exists() {
                            return None;
                        }
                        let (bytes, _, _, _) =
                            media::generate_thumb_jpeg_bytes(path, mtype, *orient).ok()?;
                        Some((asset_id.clone(), bytes))
                    })
                    .collect::<Vec<_>>()
            };
            let generated = match &pool {
                Some(p) => p.install(compute_batch),
                None => compute_batch(),
            };
            if !generated.is_empty() {
                let ids: Vec<String> = generated.iter().map(|(id, _)| id.clone()).collect();
                total_generated += generated.len();
                self.put_thumb_batch(&generated);
                on_batch_done(ids);
            }
        }

        total_generated
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS library_folders (
                id TEXT PRIMARY KEY,
                root_path TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                is_recursive INTEGER NOT NULL DEFAULT 1,
                watch_enabled INTEGER NOT NULL DEFAULT 1,
                exclude_from_duplicate_alerts INTEGER NOT NULL DEFAULT 0,
                last_scanned_at TEXT,
                status TEXT NOT NULL DEFAULT 'active'
            );

            CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY,
                folder_id TEXT NOT NULL,
                stack_id TEXT,
                paired_raw_path TEXT,
                burst_group_id TEXT,
                derived_from_asset_id TEXT,
                file_path TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                media_type TEXT NOT NULL,
                is_embedded_jpeg_fallback INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER,
                file_size_bytes INTEGER NOT NULL DEFAULT 0,
                sha256_hash TEXT NOT NULL DEFAULT '',
                perceptual_hash TEXT,
                quality_tier TEXT NOT NULL DEFAULT 'unrated',
                quality_source TEXT NOT NULL DEFAULT 'local',
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                orientation INTEGER NOT NULL DEFAULT 1,
                captured_at TEXT,
                file_created_at TEXT,
                file_modified_at TEXT,
                effective_date TEXT NOT NULL,
                effective_date_override TEXT,
                effective_date_source TEXT NOT NULL DEFAULT 'modified',
                location_lat REAL,
                location_lon REAL,
                location_source TEXT,
                location_place_name TEXT,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                rating INTEGER NOT NULL DEFAULT 0,
                flag TEXT NOT NULL DEFAULT 'none',
                color_label TEXT,
                is_trashed INTEGER NOT NULL DEFAULT 0,
                trashed_from_path TEXT,
                trashed_at TEXT,
                imported_at TEXT NOT NULL,
                backup_status TEXT,
                backup_provider TEXT,
                backed_up_at TEXT,
                backup_remote_url TEXT,
                subject_category TEXT,
                subject_confidence REAL,
                subject_source TEXT,
                face_scanned INTEGER NOT NULL DEFAULT 0,
                species_name TEXT,
                species_family TEXT,
                species_level TEXT,
                species_confidence REAL,
                species_source TEXT,
                species_geo_region TEXT,
                species_scanned INTEGER NOT NULL DEFAULT 0,
                quality_score REAL,
                eye_focus_score REAL,
                quality_reason TEXT,
                quality_scanned INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY(folder_id) REFERENCES library_folders(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_assets_effective_date ON assets(effective_date);
            CREATE INDEX IF NOT EXISTS idx_assets_trashed_eff ON assets(is_trashed, effective_date DESC);
            CREATE INDEX IF NOT EXISTS idx_assets_folder ON assets(folder_id);
            CREATE INDEX IF NOT EXISTS idx_assets_sha256 ON assets(sha256_hash);
            CREATE INDEX IF NOT EXISTS idx_assets_burst ON assets(burst_group_id);
            CREATE INDEX IF NOT EXISTS idx_assets_quality ON assets(quality_tier);

            CREATE TABLE IF NOT EXISTS asset_exif (
                asset_id TEXT PRIMARY KEY,
                camera_make TEXT,
                camera_model TEXT,
                lens_model TEXT,
                focal_length_mm REAL,
                aperture_f REAL,
                shutter_speed TEXT,
                iso INTEGER,
                gps_lat REAL,
                gps_lon REAL,
                color_space TEXT,
                icc_profile_name TEXT,
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS asset_edits (
                asset_id TEXT PRIMARY KEY,
                edit_json TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS burst_groups (
                id TEXT PRIMARY KEY,
                logical_parent_path TEXT NOT NULL,
                camera_model TEXT,
                cover_asset_id TEXT,
                started_at TEXT NOT NULL,
                ended_at TEXT NOT NULL,
                threshold_ms INTEGER NOT NULL DEFAULT 2000,
                asset_count INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS albums (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT,
                is_smart INTEGER NOT NULL DEFAULT 0,
                smart_rules_json TEXT,
                cover_asset_id TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS album_assets (
                album_id TEXT NOT NULL,
                asset_id TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                added_at TEXT NOT NULL,
                PRIMARY KEY (album_id, asset_id),
                FOREIGN KEY(album_id) REFERENCES albums(id) ON DELETE CASCADE,
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS people (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                cover_asset_id TEXT,
                is_hidden INTEGER NOT NULL DEFAULT 0,
                avatar_data_url TEXT,
                best_sharpness REAL NOT NULL DEFAULT 0,
                centroid_json TEXT,
                is_named INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS face_detections (
                id TEXT PRIMARY KEY,
                person_id TEXT NOT NULL,
                asset_id TEXT NOT NULL,
                bbox_json TEXT,
                descriptor_json TEXT,
                sharpness REAL NOT NULL DEFAULT 0,
                confidence REAL NOT NULL DEFAULT 0,
                face_crop_data_url TEXT,
                FOREIGN KEY(person_id) REFERENCES people(id) ON DELETE CASCADE,
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_face_detections_person ON face_detections(person_id);
            CREATE INDEX IF NOT EXISTS idx_face_detections_asset ON face_detections(asset_id);

            CREATE TABLE IF NOT EXISTS external_programs (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                executable_path TEXT NOT NULL,
                cli_args_template TEXT,
                shortcut_key TEXT,
                is_default INTEGER NOT NULL DEFAULT 0,
                stack_file_preference TEXT NOT NULL DEFAULT 'raw'
            );

            CREATE TABLE IF NOT EXISTS backup_targets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                target_type TEXT NOT NULL,
                destination_uri TEXT NOT NULL,
                encryption_enabled INTEGER NOT NULL DEFAULT 0,
                preserve_structure INTEGER NOT NULL DEFAULT 1,
                last_backup_at TEXT
            );

            CREATE TABLE IF NOT EXISTS asset_backups (
                asset_id TEXT NOT NULL,
                provider TEXT NOT NULL,
                remote_id TEXT,
                remote_url TEXT,
                remote_location TEXT,
                backed_up_at TEXT NOT NULL,
                PRIMARY KEY (asset_id, provider),
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_asset_backups_asset ON asset_backups(asset_id);

            CREATE TABLE IF NOT EXISTS ai_providers (
                id TEXT PRIMARY KEY,
                provider_type TEXT NOT NULL,
                display_name TEXT NOT NULL,
                model_name TEXT NOT NULL,
                is_default INTEGER NOT NULL DEFAULT 0,
                write_xmp_sidecar INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS asset_ai_analysis (
                asset_id TEXT PRIMARY KEY,
                provider_id TEXT,
                primary_subject TEXT,
                caption TEXT,
                keywords_json TEXT,
                ai_suggested_tier TEXT,
                focus_score REAL,
                focus_reason TEXT,
                analyzed_at TEXT NOT NULL,
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS asset_tags (
                asset_id TEXT NOT NULL,
                tag_path TEXT NOT NULL,
                PRIMARY KEY (asset_id, tag_path),
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS rename_history (
                batch_id TEXT NOT NULL,
                asset_id TEXT NOT NULL,
                old_path TEXT NOT NULL,
                new_path TEXT NOT NULL,
                paired_old_path TEXT,
                paired_new_path TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS integrity_check_logs (
                asset_id TEXT PRIMARY KEY,
                expected_sha256 TEXT,
                actual_sha256 TEXT,
                status TEXT NOT NULL,
                details TEXT,
                checked_at TEXT NOT NULL,
                FOREIGN KEY(asset_id) REFERENCES assets(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_asset_tags_tag ON asset_tags(tag_path);
            CREATE INDEX IF NOT EXISTS idx_rename_history_batch ON rename_history(batch_id);

            -- Recover any library folder stuck in 'scanning' status after an unexpected exit
            -- so OS filesystem watchers always attach cleanly on next launch.
            UPDATE library_folders SET status = 'active' WHERE status = 'scanning';

            -- Repair previously indexed non-EXIF assets that were stamped with a newer file copy date
            -- instead of their earlier original modification date.
            UPDATE assets
            SET effective_date = file_modified_at,
                effective_date_source = 'modified'
            WHERE effective_date_source = 'created'
              AND effective_date_override IS NULL
              AND captured_at IS NULL
              AND file_modified_at IS NOT NULL
              AND file_modified_at < effective_date;
            ",
        )
        .map_err(|e| e.to_string())?;

        // Safe idempotent column migration for online backup fields on existing catalogs
        let existing_cols: HashSet<String> = {
            let mut stmt = conn
                .prepare("PRAGMA table_info(assets)")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok()).collect()
        };
        for (col, col_type) in [
            ("backup_status", "TEXT"),
            ("backup_provider", "TEXT"),
            ("backed_up_at", "TEXT"),
            ("backup_remote_url", "TEXT"),
            ("subject_category", "TEXT"),
            ("subject_confidence", "REAL"),
            ("subject_source", "TEXT"),
            ("face_scanned", "INTEGER NOT NULL DEFAULT 0"),
            ("species_name", "TEXT"),
            ("species_family", "TEXT"),
            ("species_level", "TEXT"),
            ("species_confidence", "REAL"),
            ("species_source", "TEXT"),
            ("species_geo_region", "TEXT"),
            ("species_scanned", "INTEGER NOT NULL DEFAULT 0"),
            ("quality_score", "REAL"),
            ("eye_focus_score", "REAL"),
            ("quality_reason", "TEXT"),
            ("quality_scanned", "INTEGER NOT NULL DEFAULT 0"),
            ("dominant_color", "TEXT"),
            ("is_screenshot", "INTEGER NOT NULL DEFAULT 0"),
            ("title", "TEXT"),
            ("creator", "TEXT"),
            ("copyright", "TEXT"),
            ("ocr_text", "TEXT"),
            ("verified_sha256", "TEXT"),
        ] {
            if !existing_cols.contains(col) {
                conn.execute(
                    &format!("ALTER TABLE assets ADD COLUMN {} {}", col, col_type),
                    [],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_assets_subject ON assets(subject_category)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_assets_species ON assets(species_name)",
            [],
        );

        // Safe idempotent column migrations for `people` and `face_detections` tables
        for (table, migrations) in [
            (
                "people",
                vec![
                    ("avatar_data_url", "TEXT"),
                    ("best_sharpness", "REAL NOT NULL DEFAULT 0"),
                    ("centroid_json", "TEXT"),
                    ("is_named", "INTEGER NOT NULL DEFAULT 0"),
                ],
            ),
            (
                "face_detections",
                vec![
                    ("descriptor_json", "TEXT"),
                    ("sharpness", "REAL NOT NULL DEFAULT 0"),
                    ("confidence", "REAL NOT NULL DEFAULT 0"),
                    ("face_crop_data_url", "TEXT"),
                ],
            ),
        ] {
            let table_cols: HashSet<String> = {
                let mut stmt = conn
                    .prepare(&format!("PRAGMA table_info({})", table))
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(1))
                    .map_err(|e| e.to_string())?;
                rows.filter_map(|r| r.ok()).collect()
            };
            for (col, col_type) in migrations {
                if !table_cols.contains(col) {
                    conn.execute(
                        &format!("ALTER TABLE {} ADD COLUMN {} {}", table, col, col_type),
                        [],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_face_detections_person ON face_detections(person_id)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_face_detections_asset ON face_detections(asset_id)",
            [],
        );

        // One-time idempotent cleanup for previously indexed null-padded EXIF ASCII strings
        // (e.g. Nikon Z `"NIKKOR Z 800mm f/6.3 VR S", "", "", ""`)
        for col in ["lens_model", "camera_make", "camera_model"] {
            let dirty_vals: Vec<String> = {
                let sql = format!(
                    "SELECT DISTINCT {col} FROM asset_exif WHERE {col} LIKE '%\", \"%' OR {col} LIKE '%\",\"%' OR {col} LIKE '\"%'"
                );
                let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                rows.filter_map(|r| r.ok()).collect()
            };
            if !dirty_vals.is_empty() {
                let update_sql = format!("UPDATE asset_exif SET {col} = ?1 WHERE {col} = ?2");
                let mut upd = conn.prepare(&update_sql).map_err(|e| e.to_string())?;
                for raw in dirty_vals {
                    let cleaned = media::clean_exif_string(&raw);
                    if cleaned.as_deref() != Some(raw.as_str()) {
                        let _ = upd.execute(params![cleaned, raw]);
                    }
                }
            }
        }
        Ok(())
    }

    /// Instant non-blocking folder registration with automatic overlap deduplication:
    /// - Adding a subfolder of an already-indexed recursive folder (or re-adding the same folder)
    ///   reuses the existing folder & indexed data without creating duplicate entries or re-indexing.
    /// - Adding a recursive parent folder of an existing subfolder absorbs the child's existing assets
    ///   (preserving IDs, EXIF, thumbnails, ratings, and locations) and removes the redundant child entry.
    pub fn register_folder_dedup(
        &self,
        root_path: &str,
        is_recursive: bool,
        watch_enabled: bool,
        exclude_from_duplicate_alerts: bool,
    ) -> Result<FolderRegistration, String> {
        let path = Path::new(root_path);
        if !path.exists() {
            return Err(format!("Folder does not exist: {}", root_path));
        }

        let existing_folders = self.list_folders()?;
        let cand_key = normalize_path_key(root_path);

        // Case A: Exact match OR subfolder of an already-indexed recursive folder -> reuse existing index!
        if let Some(existing) = existing_folders.iter().find(|f| {
            let f_key = normalize_path_key(&f.root_path);
            f_key == cand_key || (f.is_recursive && is_strict_descendant_path(root_path, &f.root_path))
        }) {
            return Ok(FolderRegistration {
                folder: existing.clone(),
                reused_existing: true,
                absorbed_folder_ids: Vec::new(),
            });
        }

        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(root_path)
            .to_string();
        let id = Uuid::new_v4().to_string();

        // Case B: If adding a recursive parent of existing narrower subfolder(s), absorb their assets cleanly!
        let child_ids: Vec<String> = if is_recursive {
            existing_folders
                .iter()
                .filter(|f| is_strict_descendant_path(&f.root_path, root_path))
                .map(|f| f.id.clone())
                .collect()
        } else {
            Vec::new()
        };

        let folder_id = {
            let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO library_folders (id, root_path, name, is_recursive, watch_enabled, exclude_from_duplicate_alerts, status)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'scanning')
                 ON CONFLICT(root_path) DO UPDATE SET
                   is_recursive = excluded.is_recursive,
                   watch_enabled = excluded.watch_enabled,
                   exclude_from_duplicate_alerts = excluded.exclude_from_duplicate_alerts,
                   status = 'scanning'",
                params![
                    id,
                    root_path,
                    name,
                    is_recursive as i32,
                    watch_enabled as i32,
                    exclude_from_duplicate_alerts as i32
                ],
            )
            .map_err(|e| e.to_string())?;

            let actual_id: String = tx
                .query_row(
                    "SELECT id FROM library_folders WHERE root_path = ?1",
                    params![root_path],
                    |r| r.get::<_, String>(0),
                )
                .map_err(|e| e.to_string())?;

            for child_id in &child_ids {
                if child_id != &actual_id {
                    let _ = tx.execute(
                        "UPDATE assets SET folder_id = ?1 WHERE folder_id = ?2",
                        params![&actual_id, child_id],
                    );
                    let _ = tx.execute(
                        "DELETE FROM library_folders WHERE id = ?1",
                        params![child_id],
                    );
                }
            }

            tx.commit().map_err(|e| e.to_string())?;
            actual_id
        };

        let folder = self
            .list_folders()?
            .into_iter()
            .find(|f| f.id == folder_id)
            .ok_or_else(|| "Folder not found after insert".to_string())?;

        Ok(FolderRegistration {
            folder,
            reused_existing: false,
            absorbed_folder_ids: child_ids,
        })
    }

    /// Instant non-blocking folder registration (sets status = 'scanning' so UI stays responsive).
    pub fn register_folder(
        &self,
        root_path: &str,
        is_recursive: bool,
        watch_enabled: bool,
        exclude_from_duplicate_alerts: bool,
    ) -> Result<LibraryFolder, String> {
        Ok(self
            .register_folder_dedup(
                root_path,
                is_recursive,
                watch_enabled,
                exclude_from_duplicate_alerts,
            )?
            .folder)
    }

    pub fn add_folder(
        &self,
        root_path: &str,
        is_recursive: bool,
        watch_enabled: bool,
        exclude_from_duplicate_alerts: bool,
    ) -> Result<LibraryFolder, String> {
        let reg = self.register_folder_dedup(
            root_path,
            is_recursive,
            watch_enabled,
            exclude_from_duplicate_alerts,
        )?;
        if !reg.reused_existing {
            self.scan_folder(&reg.folder.id)?;
        }
        self.list_folders()?
            .into_iter()
            .find(|f| f.id == reg.folder.id)
            .ok_or_else(|| "Folder not found after scan".to_string())
    }

    pub fn list_folders(&self) -> Result<Vec<LibraryFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT f.id, f.root_path, f.name, f.is_recursive, f.watch_enabled,
                        f.exclude_from_duplicate_alerts, f.last_scanned_at, f.status,
                        (SELECT COUNT(*) FROM assets a WHERE a.folder_id = f.id AND a.is_trashed = 0) AS cnt,
                        (SELECT a.id FROM assets a WHERE a.folder_id = f.id AND a.is_trashed = 0 ORDER BY a.effective_date DESC LIMIT 1) AS cover_id
                 FROM library_folders f
                 ORDER BY f.name ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |r| {
                let root_path: String = r.get(1)?;
                let exists = Path::new(&root_path).exists();
                Ok(LibraryFolder {
                    id: r.get(0)?,
                    root_path,
                    name: r.get(2)?,
                    is_recursive: r.get::<_, i32>(3)? != 0,
                    watch_enabled: r.get::<_, i32>(4)? != 0,
                    exclude_from_duplicate_alerts: r.get::<_, i32>(5)? != 0,
                    last_scanned_at: r.get(6)?,
                    status: if exists {
                        r.get::<_, String>(7)?
                    } else {
                        "offline".to_string()
                    },
                    asset_count: r.get(8)?,
                    cover_asset_id: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;

        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn remove_folder(&self, folder_id: &str) -> Result<(), String> {
        let removed_asset_ids: Vec<String> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let ids = {
                let mut stmt = conn
                    .prepare("SELECT id FROM assets WHERE folder_id = ?1")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![folder_id], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                rows.filter_map(|r| r.ok()).collect::<Vec<_>>()
            };
            conn.execute("DELETE FROM library_folders WHERE id = ?1", params![folder_id])
                .map_err(|e| e.to_string())?;
            ids
        };

        if !removed_asset_ids.is_empty() {
            // Reclaim cached thumbnails from thumbnails.db in one batched transaction
            if let Ok(mut tconn) = self.thumb_conn.lock() {
                if let Ok(tx) = tconn.transaction() {
                    if let Ok(mut stmt) =
                        tx.prepare_cached("DELETE FROM thumbs WHERE asset_id = ?1")
                    {
                        for id in &removed_asset_ids {
                            let _ = stmt.execute(params![id]);
                        }
                    }
                    let _ = tx.commit();
                }
            }

            // Reclaim any cached full-screen previews in derivatives_cache/{preview_hq,actual_raw,preview}/
            let id_set: HashSet<&str> =
                removed_asset_ids.iter().map(|s| s.as_str()).collect();
            for sub in ["preview_hq", "actual_raw", "preview"] {
                let preview_dir = self.cache_dir.join(sub);
                if let Ok(entries) = fs::read_dir(&preview_dir) {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                            if id_set.contains(stem) {
                                let _ = fs::remove_file(path);
                            }
                        }
                    }
                }
            }
        }

        Ok(())
    }

    pub fn scan_folder(&self, folder_id: &str) -> Result<usize, String> {
        let never_cancel = Arc::new(AtomicBool::new(false));
        self.scan_folder_with_progress(folder_id, never_cancel, |_| {}, |_| {})
    }

    /// Multi-core Rayon background scan utilizing all CPU cores, streaming Picasa-like progress callbacks with instant cancel.
    pub fn scan_folder_with_progress<F, G>(
        &self,
        folder_id: &str,
        cancel_flag: Arc<AtomicBool>,
        on_progress: F,
        on_thumbs_updated: G,
    ) -> Result<usize, String>
    where
        F: Fn(ScanProgressEvent) + Send + Sync,
        G: Fn(Vec<String>) + Send + Sync,
    {
        let (root_path, folder_name, is_recursive) = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let _ = conn.execute(
                "UPDATE library_folders SET status = 'scanning' WHERE id = ?1",
                params![folder_id],
            );
            conn.query_row(
                "SELECT root_path, name, is_recursive FROM library_folders WHERE id = ?1",
                params![folder_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i32>(2)? != 0,
                    ))
                },
            )
            .map_err(|e| e.to_string())?
        };

        let root = Path::new(&root_path);
        if !root.exists() {
            return Ok(0);
        }

        let walker = if is_recursive {
            WalkDir::new(root)
        } else {
            WalkDir::new(root).max_depth(1)
        };

        // Fast discovery pass so we can report accurate total_discovered for the progress bar
        let mut discovered: Vec<(PathBuf, &'static str, &'static str)> = Vec::new();
        for entry in walker.into_iter().filter_map(|e| e.ok()) {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if path.to_string_lossy().contains(".photoapp_trash") {
                continue;
            }
            if let Some((media_type, mime_type)) = media::classify_media(path) {
                discovered.push((path.to_path_buf(), media_type, mime_type));
            }
        }

        let total_discovered = discovered.len();
        if cancel_flag.load(Ordering::Relaxed) {
            if let Ok(conn) = self.conn.lock() {
                let _ = conn.execute(
                    "UPDATE library_folders SET status = 'active' WHERE id = ?1",
                    params![folder_id],
                );
            }
            on_progress(ScanProgressEvent {
                folder_id: folder_id.to_string(),
                folder_name,
                scanned_count: 0,
                total_discovered,
                current_file: "Scan cancelled".to_string(),
                last_asset_id: None,
                done: true,
                cancelled: true,
            });
            return Ok(0);
        }

        // Pre-load ALL existing indexed files (keyed by normalized path across the entire catalog) & existing thumb IDs
        // so already-indexed files from overlapping/absorbed folders are reused in O(1) without duplicate indexing!
        let existing_thumbs = self.get_existing_thumb_ids();
        let existing_map: HashMap<String, (String, i64, Option<String>, String, i32)> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare("SELECT file_path, id, file_size_bytes, file_modified_at, media_type, orientation FROM assets")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let fp: String = r.get(0)?;
                    Ok((
                        normalize_path_key(&fp),
                        (
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, i32>(5)?,
                        ),
                    ))
                })
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            rows
        };

        let seen_paths: HashSet<String> = discovered
            .iter()
            .map(|(p, _, _)| normalize_path_key(&p.to_string_lossy()))
            .collect();

        on_progress(ScanProgressEvent {
            folder_id: folder_id.to_string(),
            folder_name: folder_name.clone(),
            scanned_count: 0,
            total_discovered,
            current_file: format!("Phase 1: Fast indexing {} files...", total_discovered),
            last_asset_id: None,
            done: false,
            cancelled: false,
        });

        let indexed_counter = AtomicUsize::new(0);
        let scanned_counter = AtomicUsize::new(0);
        let mut last_asset_id: Option<String> = None;
        let mut needs_phase2_thumbs: Vec<(String, PathBuf, String, i32)> = Vec::new();

        // Dedicated worker pool capped cleanly (max 10 I/O threads) to maximize multi-core speed without thrashing HDD/USB
        let thread_count = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 10))
            .unwrap_or(8);
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(thread_count)
            .build()
            .ok();

        // PHASE 1: First batch of 24 flushes IMMEDIATELY so photos appear on screen in <150ms, then chunks of 120 for peak throughput!
        let mut cursor_idx = 0usize;
        while cursor_idx < discovered.len() {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            let batch_size = if cursor_idx == 0 { 24 } else { 120 };
            let end_idx = (cursor_idx + batch_size).min(discovered.len());
            let chunk = &discovered[cursor_idx..end_idx];
            cursor_idx = end_idx;

            let process_chunk = || {
                chunk
                    .par_iter()
                    .filter_map(|(path, media_type, mime_type)| {
                        if cancel_flag.load(Ordering::Relaxed) {
                            return None;
                        }
                        let path_str = path.to_string_lossy().to_string();
                        let meta = fs::metadata(path).ok()?;
                        let file_size = meta.len() as i64;
                        let file_modified_at = meta
                            .modified()
                            .ok()
                            .map(|t| DateTime::<Utc>::from(t).to_rfc3339());

                        // Zero-lock skip check for unchanged files (global normalized-path lookup reuses existing data!)
                        let path_key = normalize_path_key(&path_str);
                        if let Some((existing_id, old_sz, old_mtime, old_mtype, old_orient)) =
                            existing_map.get(&path_key)
                        {
                            if *old_sz == file_size && *old_mtime == file_modified_at {
                                let missing_thumb = !existing_thumbs.contains(existing_id);
                                return Some(Err((
                                    existing_id.clone(),
                                    missing_thumb.then(|| (path.clone(), old_mtype.clone(), *old_orient)),
                                )));
                            }
                        }

                        let file_created_at = meta
                            .created()
                            .ok()
                            .map(|t| DateTime::<Utc>::from(t).to_rfc3339());
                        let file_name = path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("unknown")
                            .to_string();

                        // SINGLE-OPEN header scan: 1 open() instead of 4, extracts fingerprint + EXIF + dimensions + embedded thumb!
                        let hdr = media::scan_header_single_open(path, media_type, meta.len());

                        let (effective_date, effective_date_source) = Self::resolve_effective_date(
                            &hdr.captured_at,
                            &file_created_at,
                            &file_modified_at,
                        );

                        let (loc_lat, loc_lon, loc_src) = match &hdr.exif {
                            Some(ex) if ex.gps_lat.is_some() && ex.gps_lon.is_some() => {
                                (ex.gps_lat, ex.gps_lon, Some("exif".to_string()))
                            }
                            _ => (None, None, None),
                        };

                        let has_camera_exif = hdr
                            .exif
                            .as_ref()
                            .map(|e| e.camera_model.is_some() || e.camera_make.is_some())
                            .unwrap_or(false);
                        let is_screenshot = media::detect_is_screenshot(
                            &file_name,
                            media_type,
                            has_camera_exif,
                            hdr.width,
                            hdr.height,
                        );
                        let (perceptual_hash, dominant_color) = hdr
                            .thumb_bytes
                            .as_deref()
                            .and_then(media::compute_dhash_and_color_from_jpeg)
                            .map(|(h, c)| (Some(h), Some(c)))
                            .unwrap_or((None, None));

                        Some(Ok(PreparedAsset {
                            id: Uuid::new_v4().to_string(),
                            file_path: path_str,
                            file_name,
                            mime_type: mime_type.to_string(),
                            media_type: media_type.to_string(),
                            is_embedded_jpeg_fallback: *media_type == "raw",
                            duration_ms: hdr.duration_ms,
                            file_size_bytes: file_size,
                            sha256_hash: hdr.fingerprint,
                            perceptual_hash,
                            dominant_color,
                            is_screenshot,
                            width: hdr.width,
                            height: hdr.height,
                            orientation: hdr.orientation,
                            captured_at: hdr.captured_at,
                            file_created_at,
                            file_modified_at,
                            effective_date,
                            effective_date_source,
                            location_lat: loc_lat,
                            location_lon: loc_lon,
                            location_source: loc_src,
                            exif: hdr.exif,
                            thumb_bytes: hdr.thumb_bytes,
                        }))
                    })
                    .collect::<Vec<_>>()
            };

            let chunk_results = match &pool {
                Some(p) => p.install(process_chunk),
                None => process_chunk(),
            };

            // Batch-commit prepared assets in ONE single SQLite transaction (50x faster than per-file commits!)
            let mut thumb_batch: Vec<(String, Vec<u8>)> = Vec::new();
            let mut chunk_last_file = String::new();
            let mut chunk_preview_id: Option<String> = None;

            {
                let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
                if let Ok(tx) = conn.transaction() {
                    let now = Utc::now().to_rfc3339();
                    for res in chunk_results {
                        match res {
                            Err((existing_id, missing_thumb)) => {
                                if let Some((p, mt, orient)) = missing_thumb {
                                    needs_phase2_thumbs.push((existing_id.clone(), p, mt, orient));
                                }
                                chunk_preview_id = Some(existing_id);
                            }
                            Ok(item) => {
                                chunk_last_file = item.file_name.clone();
                                let insert_ok = tx.execute(
                                    "INSERT INTO assets (
                                        id, folder_id, file_path, file_name, mime_type, media_type, is_embedded_jpeg_fallback,
                                        duration_ms, file_size_bytes, sha256_hash, width, height, orientation,
                                        captured_at, file_created_at, file_modified_at, effective_date, effective_date_source,
                                        location_lat, location_lon, location_source, imported_at,
                                        perceptual_hash, dominant_color, is_screenshot
                                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)
                                     ON CONFLICT(file_path) DO UPDATE SET
                                        duration_ms = COALESCE(excluded.duration_ms, assets.duration_ms),
                                        file_size_bytes = excluded.file_size_bytes,
                                        sha256_hash = excluded.sha256_hash,
                                        perceptual_hash = COALESCE(excluded.perceptual_hash, assets.perceptual_hash),
                                        dominant_color = COALESCE(excluded.dominant_color, assets.dominant_color),
                                        is_screenshot = CASE WHEN excluded.is_screenshot = 1 THEN 1 ELSE assets.is_screenshot END,
                                        width = CASE WHEN excluded.width > 0 THEN excluded.width ELSE assets.width END,
                                        height = CASE WHEN excluded.height > 0 THEN excluded.height ELSE assets.height END,
                                        orientation = excluded.orientation,
                                        captured_at = COALESCE(excluded.captured_at, assets.captured_at),
                                        file_created_at = COALESCE(excluded.file_created_at, assets.file_created_at),
                                        file_modified_at = excluded.file_modified_at,
                                        effective_date = CASE WHEN assets.effective_date_override IS NULL THEN excluded.effective_date ELSE assets.effective_date END,
                                        effective_date_source = CASE WHEN assets.effective_date_override IS NULL THEN excluded.effective_date_source ELSE assets.effective_date_source END",
                                    params![
                                        item.id,
                                        folder_id,
                                        item.file_path,
                                        item.file_name,
                                        item.mime_type,
                                        item.media_type,
                                        item.is_embedded_jpeg_fallback as i32,
                                        item.duration_ms,
                                        item.file_size_bytes,
                                        item.sha256_hash,
                                        item.width,
                                        item.height,
                                        item.orientation,
                                        item.captured_at,
                                        item.file_created_at,
                                        item.file_modified_at,
                                        item.effective_date,
                                        item.effective_date_source,
                                        item.location_lat,
                                        item.location_lon,
                                        item.location_source,
                                        now,
                                        item.perceptual_hash,
                                        item.dominant_color,
                                        item.is_screenshot as i32
                                    ],
                                ).is_ok();

                                if insert_ok {
                                    let actual_id: String = tx
                                        .query_row(
                                            "SELECT id FROM assets WHERE file_path = ?1",
                                            params![&item.file_path],
                                            |r| r.get(0),
                                        )
                                        .unwrap_or(item.id);

                                    if let Some(ex) = item.exif {
                                        let _ = tx.execute(
                                            "INSERT OR REPLACE INTO asset_exif (
                                                asset_id, camera_make, camera_model, lens_model, focal_length_mm,
                                                aperture_f, shutter_speed, iso, gps_lat, gps_lon, color_space, icc_profile_name
                                             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                                            params![
                                                actual_id,
                                                ex.camera_make,
                                                ex.camera_model,
                                                ex.lens_model,
                                                ex.focal_length_mm,
                                                ex.aperture_f,
                                                ex.shutter_speed,
                                                ex.iso,
                                                ex.gps_lat,
                                                ex.gps_lon,
                                                ex.color_space,
                                                ex.icc_profile_name
                                            ],
                                        );
                                    }

                                    indexed_counter.fetch_add(1, Ordering::Relaxed);
                                    if let Some(bytes) = item.thumb_bytes {
                                        chunk_preview_id = Some(actual_id.clone());
                                        thumb_batch.push((actual_id, bytes));
                                    } else {
                                        needs_phase2_thumbs.push((
                                            actual_id,
                                            PathBuf::from(item.file_path),
                                            item.media_type,
                                            item.orientation,
                                        ));
                                    }
                                }
                            }
                        }
                    }
                    let _ = tx.commit();
                };
            }

            // Flush all embedded thumbnails for this chunk into thumbnails.db in ONE single transaction
            if !thumb_batch.is_empty() {
                self.put_thumb_batch(&thumb_batch);
            }

            if let Some(pid) = chunk_preview_id {
                last_asset_id = Some(pid);
            }
            let count = scanned_counter.fetch_add(chunk.len(), Ordering::Relaxed) + chunk.len();

            if !cancel_flag.load(Ordering::Relaxed) {
                on_progress(ScanProgressEvent {
                    folder_id: folder_id.to_string(),
                    folder_name: folder_name.clone(),
                    scanned_count: count.min(total_discovered),
                    total_discovered,
                    current_file: chunk_last_file,
                    last_asset_id: last_asset_id.clone(),
                    done: false,
                    cancelled: false,
                });
            }
        }

        let was_cancelled = cancel_flag.load(Ordering::Relaxed);
        let final_scanned = scanned_counter.load(Ordering::Relaxed).min(total_discovered);
        let final_indexed = indexed_counter.load(Ordering::Relaxed);
        let final_asset_id = last_asset_id;

        // Remove deleted files only if full scan completed (don't prune on cancel)
        let mut pruned_ids: Vec<String> = Vec::new();
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            if !was_cancelled {
                let mut stmt = conn
                    .prepare("SELECT id, file_path FROM assets WHERE folder_id = ?1 AND is_trashed = 0")
                    .map_err(|e| e.to_string())?;
                let existing: Vec<(String, String)> = stmt
                    .query_map(params![folder_id], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map_err(|e| e.to_string())?
                    .filter_map(|r| r.ok())
                    .collect();
                for (id, fp) in existing {
                    let norm_fp = normalize_path_key(&fp);
                    if !seen_paths.contains(&norm_fp) && !Path::new(&fp).exists() {
                        pruned_ids.push(id);
                    }
                }
            }
            let _ = conn.execute(
                "UPDATE library_folders SET last_scanned_at = ?1, status = 'active' WHERE id = ?2",
                params![Utc::now().to_rfc3339(), folder_id],
            );
        }
        if !pruned_ids.is_empty() {
            let _ = self.delete_assets_cleanup(&pruned_ids);
        }

        let _ = self.recompute_burst_groups(2000, 30_000, 50);

        // Emit Phase 1 completion immediately so the UI is 100% browsable right away!
        on_progress(ScanProgressEvent {
            folder_id: folder_id.to_string(),
            folder_name: folder_name.clone(),
            scanned_count: final_scanned,
            total_discovered,
            current_file: if was_cancelled {
                "Scan cancelled".to_string()
            } else {
                String::new()
            },
            last_asset_id: final_asset_id,
            done: true,
            cancelled: was_cancelled,
        });

        // PHASE 2 (Quiet Background Backfill): For photos that had no embedded EXIF thumbnail (e.g. PNG/WebP/HEIC/edited JPEG),
        // generate 320px AVX2 thumbnails quietly in batches of 40 without blocking the user's browsing!
        if !was_cancelled && !needs_phase2_thumbs.is_empty() {
            for batch in needs_phase2_thumbs.chunks(40) {
                if cancel_flag.load(Ordering::Relaxed) {
                    break;
                }
                let compute_batch = || {
                    batch
                        .par_iter()
                        .filter_map(|(asset_id, path, mtype, orient)| {
                            if cancel_flag.load(Ordering::Relaxed) {
                                return None;
                            }
                            let (bytes, _, _, _) =
                                media::generate_thumb_jpeg_bytes(path, mtype, *orient).ok()?;
                            Some((asset_id.clone(), bytes))
                        })
                        .collect::<Vec<_>>()
                };
                let generated = match &pool {
                    Some(p) => p.install(compute_batch),
                    None => compute_batch(),
                };
                if !generated.is_empty() {
                    let ids: Vec<String> = generated.iter().map(|(id, _)| id.clone()).collect();
                    self.put_thumb_batch(&generated);
                    on_thumbs_updated(ids);
                }
            }
        }

        Ok(final_indexed)
    }

    pub fn index_single_file(
        &self,
        folder_id: &str,
        path: &Path,
        media_type: &str,
        mime_type: &str,
        fallback_location: Option<(f64, f64, Option<String>)>,
    ) -> Result<Option<String>, String> {
        let path_str = path.to_string_lossy().to_string();
        let meta = fs::metadata(path).map_err(|e| e.to_string())?;
        let file_size = meta.len() as i64;
        let file_modified_at: Option<String> = meta
            .modified()
            .ok()
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339());
        let file_created_at: Option<String> = meta
            .created()
            .ok()
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339());

        // Skip if already indexed with same size & modified timestamp
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let existing: Option<(i64, Option<String>)> = conn
                .query_row(
                    "SELECT file_size_bytes, file_modified_at FROM assets WHERE file_path = ?1",
                    params![path_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some((sz, mtime)) = existing {
                if sz == file_size && mtime == file_modified_at {
                    return Ok(None);
                }
            }
        }

        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("unknown")
            .to_string();

        let sha256 = media::compute_fast_fingerprint(path).unwrap_or_default();
        let (exif_opt, captured_at, orientation, exif_w, exif_h) = if media_type != "video" {
            media::parse_exif(path)
        } else {
            (None, None, 1, 0, 0)
        };

        // Strict F5 timestamp priority: EXIF Taken -> earliest of File Created / File Modified
        let (effective_date, effective_date_source) = Self::resolve_effective_date(
            &captured_at,
            &file_created_at,
            &file_modified_at,
        );

        let id = Uuid::new_v4().to_string();
        let (mut width, mut height) = if exif_w > 0 && exif_h > 0 {
            (exif_w, exif_h)
        } else {
            media::read_dimensions_fast(path, media_type)
        };
        if matches!(orientation, 5 | 6 | 7 | 8) && width > 0 && height > 0 {
            std::mem::swap(&mut width, &mut height);
        }
        let phash: Option<String> = None;
        let used_raw_fallback = media_type == "raw";
        let duration_ms = if media_type == "video" {
            media::parse_video_duration_ms(path)
        } else {
            None
        };

        // Fast thumbnail into thumbnails.db (embedded EXIF/RAW first, AVX2 or native video thumb fallback)
        let thumb_bytes = if media_type != "video" {
            media::try_phase1_embedded_thumb(path, media_type, orientation)
                .or_else(|| media::generate_thumb_jpeg_bytes(path, media_type, orientation).ok().map(|v| v.0))
        } else {
            media::generate_video_thumb_jpeg_bytes(path, 320)
        };

        // Resolve GPS: EXIF takes precedence, otherwise optional import fallback location
        let (loc_lat, loc_lon, loc_src, loc_place) = match (&exif_opt, fallback_location) {
            (Some(ex), _) if ex.gps_lat.is_some() && ex.gps_lon.is_some() => (
                ex.gps_lat,
                ex.gps_lon,
                Some("exif".to_string()),
                None,
            ),
            (_, Some((lat, lon, place))) => {
                (Some(lat), Some(lon), Some("user".to_string()), place)
            }
            _ => (None, None, None, None),
        };

        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO assets (
                id, folder_id, file_path, file_name, mime_type, media_type, is_embedded_jpeg_fallback,
                duration_ms, file_size_bytes, sha256_hash, perceptual_hash, width, height, orientation,
                captured_at, file_created_at, file_modified_at, effective_date, effective_date_source,
                location_lat, location_lon, location_source, location_place_name, imported_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)
             ON CONFLICT(file_path) DO UPDATE SET
                duration_ms = COALESCE(excluded.duration_ms, assets.duration_ms),
                file_size_bytes = excluded.file_size_bytes,
                sha256_hash = excluded.sha256_hash,
                perceptual_hash = excluded.perceptual_hash,
                width = excluded.width,
                height = excluded.height,
                file_modified_at = excluded.file_modified_at",
            params![
                id,
                folder_id,
                path_str,
                file_name,
                mime_type,
                media_type,
                used_raw_fallback as i32,
                duration_ms,
                file_size,
                sha256,
                phash,
                width,
                height,
                orientation,
                captured_at,
                file_created_at,
                file_modified_at,
                effective_date,
                effective_date_source,
                loc_lat,
                loc_lon,
                loc_src,
                loc_place,
                now
            ],
        )
        .map_err(|e| e.to_string())?;

        let actual_id: String = conn
            .query_row(
                "SELECT id FROM assets WHERE file_path = ?1",
                params![path_str],
                |r| r.get(0),
            )
            .unwrap_or(id);

        if let Some(ex) = exif_opt {
            let _ = conn.execute(
                "INSERT OR REPLACE INTO asset_exif (
                    asset_id, camera_make, camera_model, lens_model, focal_length_mm,
                    aperture_f, shutter_speed, iso, gps_lat, gps_lon, color_space, icc_profile_name
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    actual_id,
                    ex.camera_make,
                    ex.camera_model,
                    ex.lens_model,
                    ex.focal_length_mm,
                    ex.aperture_f,
                    ex.shutter_speed,
                    ex.iso,
                    ex.gps_lat,
                    ex.gps_lon,
                    ex.color_space,
                    ex.icc_profile_name
                ],
            );
        }

        if let Some(bytes) = thumb_bytes {
            self.put_thumb_blob(&actual_id, &bytes);
        }

        Ok(Some(actual_id))
    }

    /// Logical parent folder treats sibling RAW/ and JPEG/ subfolders under the same date/album directory as one scope (F4, F13).
    fn logical_parent_scope(file_path: &str) -> String {
        let p = Path::new(file_path);
        let Some(parent) = p.parent() else {
            return String::new();
        };
        if let Some(name) = parent.file_name().and_then(|n| n.to_str()) {
            let lower = name.to_ascii_lowercase();
            if lower == "raw" || lower == "jpeg" || lower == "jpg" {
                if let Some(grand) = parent.parent() {
                    return grand.to_string_lossy().to_string();
                }
            }
        }
        parent.to_string_lossy().to_string()
    }

    /// F13 Continuous Shutter Detection with sibling RAW/JPEG awareness & runaway-chain cap.
    /// Runs atomically inside a single SQLite transaction so 64k+ libraries complete in ~50ms without locking media://.
    pub fn recompute_burst_groups(
        &self,
        threshold_ms: i64,
        max_duration_ms: i64,
        max_frames: usize,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("UPDATE assets SET burst_group_id = NULL", [])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM burst_groups", [])
            .map_err(|e| e.to_string())?;

        struct RowItem {
            id: String,
            ts_ms: i64,
            ts_str: String,
            quality: String,
        }

        let mut by_scope: HashMap<(String, String), Vec<RowItem>> = HashMap::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT a.id, a.file_path, COALESCE(a.effective_date_override, a.effective_date) AS ts,
                            COALESCE(e.camera_model, '') AS cam, a.quality_tier
                     FROM assets a
                     LEFT JOIN asset_exif e ON e.asset_id = a.id
                     WHERE a.is_trashed = 0 AND a.media_type != 'video'
                     ORDER BY ts ASC",
                )
                .map_err(|e| e.to_string())?;

            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in rows.flatten() {
                let (id, fp, ts_str, cam, quality) = row;
                let Ok(dt) = DateTime::parse_from_rfc3339(&ts_str) else {
                    continue;
                };
                let scope = Self::logical_parent_scope(&fp);
                by_scope
                    .entry((scope, cam))
                    .or_default()
                    .push(RowItem {
                        id,
                        ts_ms: dt.timestamp_millis(),
                        ts_str,
                        quality,
                    });
            }
        }

        for ((scope, cam), items) in by_scope {
            let mut cluster: Vec<(String, String, String)> = Vec::new();
            let mut first_ms = 0i64;
            let mut last_ms = 0i64;

            for item in &items {
                let can_join = if cluster.is_empty() {
                    true
                } else {
                    (item.ts_ms - last_ms) <= threshold_ms
                        && (item.ts_ms - first_ms) <= max_duration_ms
                        && cluster.len() < max_frames
                };

                if can_join {
                    if cluster.is_empty() {
                        first_ms = item.ts_ms;
                    }
                    last_ms = item.ts_ms;
                    cluster.push((item.id.clone(), item.ts_str.clone(), item.quality.clone()));
                } else {
                    if cluster.len() >= 2 {
                        Self::save_burst_cluster(&tx, &scope, &cam, threshold_ms, &cluster)?;
                    }
                    cluster.clear();
                    first_ms = item.ts_ms;
                    last_ms = item.ts_ms;
                    cluster.push((item.id.clone(), item.ts_str.clone(), item.quality.clone()));
                }
            }
            if cluster.len() >= 2 {
                Self::save_burst_cluster(&tx, &scope, &cam, threshold_ms, &cluster)?;
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    fn save_burst_cluster(
        conn: &Connection,
        scope: &str,
        cam: &str,
        threshold_ms: i64,
        cluster: &[(String, String, String)],
    ) -> Result<(), String> {
        let group_id = Uuid::new_v4().to_string();
        let cover_id = cluster
            .iter()
            .find(|(_, _, q)| q == "hi")
            .or_else(|| cluster.first())
            .map(|(id, _, _)| id.clone())
            .unwrap_or_default();
        let started_at = cluster.first().map(|(_, t, _)| t.clone()).unwrap_or_default();
        let ended_at = cluster.last().map(|(_, t, _)| t.clone()).unwrap_or_default();

        conn.execute(
            "INSERT INTO burst_groups (id, logical_parent_path, camera_model, cover_asset_id, started_at, ended_at, threshold_ms, asset_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                group_id,
                scope,
                cam,
                cover_id,
                started_at,
                ended_at,
                threshold_ms,
                cluster.len() as i64
            ],
        )
        .map_err(|e| e.to_string())?;

        for (asset_id, _, _) in cluster {
            conn.execute(
                "UPDATE assets SET burst_group_id = ?1 WHERE id = ?2",
                params![group_id, asset_id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn query_assets(&self, q: &AssetQueryParams) -> Result<Vec<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let trashed_flag: i64 = if q.include_trashed.unwrap_or(false) { 1 } else { 0 };
        let date_group_desc = q.date_group_order.as_deref().unwrap_or("desc") != "asc";
        let intra_day_asc = q.intra_day_order.as_deref().unwrap_or("asc") != "desc";

        let group_dir = if date_group_desc { "DESC" } else { "ASC" };
        let day_dir = if intra_day_asc { "ASC" } else { "DESC" };

        let mut where_clauses = vec!["a.is_trashed = ?".to_string()];
        let mut bind_vals: Vec<rusqlite::types::Value> = vec![rusqlite::types::Value::Integer(trashed_flag)];

        if let Some(ref fid) = q.folder_id {
            where_clauses.push("a.folder_id = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(fid.clone()));
        }
        if let Some(ref qt) = q.quality_tier {
            where_clauses.push("a.quality_tier = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(qt.clone()));
        }
        if q.favorite_only.unwrap_or(false) {
            where_clauses.push("a.is_favorite = 1".to_string());
        }
        if let Some(min_r) = q.min_rating {
            where_clauses.push("a.rating >= ?".to_string());
            bind_vals.push(rusqlite::types::Value::Integer(min_r as i64));
        }
        if let Some(ref fl) = q.flag {
            where_clauses.push("a.flag = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(fl.clone()));
        }
        if let Some(ref mt) = q.media_type {
            where_clauses.push("a.media_type = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(mt.clone()));
        }

        // Default limit = -1 (unbounded in SQLite) so large libraries (64k-250k+ photos) are never silently truncated!
        let limit = q.limit.unwrap_or(-1);
        let offset = q.offset.unwrap_or(0);
        bind_vals.push(rusqlite::types::Value::Integer(limit));
        bind_vals.push(rusqlite::types::Value::Integer(offset));

        let sql = format!(
            "{} WHERE {}
             ORDER BY substr(eff_date, 1, 10) {group_dir}, eff_date {day_dir}
             LIMIT ? OFFSET ?",
            ASSET_SELECT_SQL,
            where_clauses.join(" AND ")
        );

        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(bind_vals.iter()), row_to_asset)
            .map_err(|e| e.to_string())?;

        let mut results: Vec<Asset> = rows.filter_map(|r| r.ok()).collect();

        // Hydrate detected/named people onto each Asset in O(1) per asset for instant name search
        if !results.is_empty() {
            let mut people_by_asset: HashMap<String, Vec<String>> = HashMap::new();
            if let Ok(mut pstmt) = conn.prepare(
                "SELECT fd.asset_id, p.name
                 FROM face_detections fd
                 INNER JOIN people p ON p.id = fd.person_id
                 WHERE p.is_hidden = 0 AND p.name != ''",
            ) {
                if let Ok(prows) = pstmt.query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                }) {
                    for (aid, pname) in prows.flatten() {
                        let entry = people_by_asset.entry(aid).or_default();
                        if !entry.iter().any(|n| n.eq_ignore_ascii_case(&pname)) {
                            entry.push(pname);
                        }
                    }
                }
            }
            if !people_by_asset.is_empty() {
                for a in &mut results {
                    if let Some(names) = people_by_asset.remove(&a.id) {
                        a.people_names = names;
                    }
                }
            }

            // Hydrate hierarchical tags onto each Asset in O(1) per asset
            let mut tags_by_asset: HashMap<String, Vec<String>> = HashMap::new();
            if let Ok(mut tstmt) = conn.prepare(
                "SELECT asset_id, tag_path FROM asset_tags ORDER BY tag_path ASC",
            ) {
                if let Ok(trows) = tstmt.query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                }) {
                    for (aid, tag_path) in trows.flatten() {
                        tags_by_asset.entry(aid).or_default().push(tag_path);
                    }
                }
            }
            if !tags_by_asset.is_empty() {
                for a in &mut results {
                    if let Some(tags) = tags_by_asset.remove(&a.id) {
                        a.tags = tags;
                    }
                }
            }
        }

        // Apply optional in-memory filters cleanly
        if let Some(ref fid) = q.folder_id {
            results.retain(|a| &a.folder_id == fid);
        }
        if let Some(ref sub) = q.subfolder_path {
            let norm = sub.to_ascii_lowercase();
            results.retain(|a| a.file_path.to_ascii_lowercase().starts_with(&norm));
        }
        if let Some(ref qt) = q.quality_tier {
            results.retain(|a| &a.quality_tier == qt);
        }
        if q.favorite_only.unwrap_or(false) {
            results.retain(|a| a.is_favorite);
        }
        if let Some(min_r) = q.min_rating {
            results.retain(|a| a.rating >= min_r);
        }
        if let Some(ref fl) = q.flag {
            results.retain(|a| &a.flag == fl);
        }
        if let Some(ref mt) = q.media_type {
            results.retain(|a| &a.media_type == mt);
        }
        if let Some(ref sq) = q.search_query {
            let needle = sq.trim().to_ascii_lowercase();
            if !needle.is_empty() {
                results.retain(|a| {
                    a.file_name.to_ascii_lowercase().contains(&needle)
                        || a.location_place_name
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                        || a.ai_subject
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                        || a.ai_caption
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                        || a.ai_keywords
                            .iter()
                            .any(|k| k.to_ascii_lowercase().contains(&needle))
                        || a.people_names
                            .iter()
                            .any(|p| p.to_ascii_lowercase().contains(&needle))
                        || a.subject_category
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                        || a.species_name
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                        || a.species_family
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                        || a.exif
                            .as_ref()
                            .and_then(|e| e.camera_model.as_deref())
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                        || a.exif
                            .as_ref()
                            .and_then(|e| e.lens_model.as_deref())
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(&needle)
                });
            }
        }

        Ok(results)
    }

    /// Find an already-indexed asset ID by exact or normalized path (Windows case/slash safe).
    pub fn find_asset_id_by_path(&self, file_path: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(exact_id) = conn
            .query_row(
                "SELECT id FROM assets WHERE file_path = ?1 LIMIT 1",
                params![file_path],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        {
            return Ok(Some(exact_id));
        }

        let target_key = normalize_path_key(file_path);
        let file_name = Path::new(file_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        if file_name.is_empty() {
            return Ok(None);
        }

        let mut stmt = conn
            .prepare("SELECT id, file_path FROM assets WHERE lower(file_name) = lower(?1)")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![file_name], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            if normalize_path_key(&row.1) == target_key {
                return Ok(Some(row.0));
            }
        }
        Ok(None)
    }

    /// Fetch a single hydrated Asset by ID.
    pub fn get_asset_by_id(&self, asset_id: &str) -> Result<Option<Asset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sql = format!("{} WHERE a.id = ?1 LIMIT 1", ASSET_SELECT_SQL);
        let mut opt = conn
            .query_row(&sql, params![asset_id], row_to_asset)
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(ref mut asset) = opt {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT DISTINCT p.name
                 FROM face_detections fd
                 INNER JOIN people p ON p.id = fd.person_id
                 WHERE fd.asset_id = ?1 AND p.is_hidden = 0 AND p.name != ''",
            ) {
                if let Ok(rows) = stmt.query_map(params![asset_id], |r| r.get::<_, String>(0)) {
                    asset.people_names = rows.filter_map(|r| r.ok()).collect();
                }
            }
            if let Ok(mut stmt) = conn.prepare(
                "SELECT tag_path FROM asset_tags WHERE asset_id = ?1 ORDER BY tag_path ASC",
            ) {
                if let Ok(rows) = stmt.query_map(params![asset_id], |r| r.get::<_, String>(0)) {
                    asset.tags = rows.filter_map(|r| r.ok()).collect();
                }
            }
        }
        Ok(opt)
    }

    /// Find an existing LibraryFolder that already covers `target_dir` (exact match or recursive ancestor).
    pub fn find_covering_folder(&self, target_dir: &str) -> Result<Option<LibraryFolder>, String> {
        let folders = self.list_folders()?;
        let target_key = normalize_path_key(target_dir);
        if let Some(exact) = folders
            .iter()
            .find(|f| normalize_path_key(&f.root_path) == target_key)
        {
            return Ok(Some(exact.clone()));
        }
        Ok(folders
            .into_iter()
            .find(|f| f.is_recursive && is_strict_descendant_path(target_dir, &f.root_path)))
    }

    pub fn get_cache_size_bytes(&self) -> i64 {
        let dir_bytes: i64 = WalkDir::new(&self.cache_dir)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter_map(|e| e.metadata().ok())
            .filter(|m| m.is_file())
            .map(|m| m.len() as i64)
            .sum();
        let thumb_db_bytes = fs::metadata(&self.thumb_db_path)
            .map(|m| m.len() as i64)
            .unwrap_or(0);
        dir_bytes + thumb_db_bytes
    }

    /// Enforce derivative cache LRU quota (F23), evicting oldest large previews first.
    pub fn enforce_cache_quota(&self, max_bytes: i64) -> Result<i64, String> {
        let mut current = self.get_cache_size_bytes();
        if current <= max_bytes {
            return Ok(current);
        }
        let mut files: Vec<(PathBuf, std::time::SystemTime, i64)> = Vec::new();
        for sub in ["preview", "preview_hq", "actual_raw"] {
            let preview_dir = self.cache_dir.join(sub);
            files.extend(
                WalkDir::new(&preview_dir)
                    .into_iter()
                    .filter_map(|e| e.ok())
                    .filter_map(|e| {
                        let meta = e.metadata().ok()?;
                        if !meta.is_file() {
                            return None;
                        }
                        let t = meta.accessed().or_else(|_| meta.modified()).ok()?;
                        Some((e.into_path(), t, meta.len() as i64))
                    }),
            );
        }
        files.sort_by_key(|f| f.1);
        for (path, _, sz) in files {
            if current <= max_bytes {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                current -= sz;
            }
        }
        Ok(current)
    }

    pub fn export_catalog_backup(&self, dest_path: &Path) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        fs::copy(&self.db_path, dest_path).map_err(|e| e.to_string())?;
        Ok(dest_path.to_string_lossy().to_string())
    }

    pub fn load_user_settings(&self) -> UserSettings {
        fs::read_to_string(&self.settings_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<UserSettings>(&raw).ok())
            .unwrap_or_default()
    }

    pub fn save_user_settings(&self, settings: &UserSettings) -> Result<(), String> {
        if let Some(parent) = self.settings_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        let tmp_path = self.settings_path.with_extension("json.tmp");
        fs::write(&tmp_path, format!("{}\n", json)).map_err(|e| e.to_string())?;
        if fs::rename(&tmp_path, &self.settings_path).is_err() {
            fs::write(&self.settings_path, format!("{}\n", json)).map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&tmp_path);
        }
        Ok(())
    }

    pub fn get_file_size_with_wal(path: &Path) -> i64 {
        let main_sz = fs::metadata(path).map(|m| m.len() as i64).unwrap_or(0);
        let wal_path = PathBuf::from(format!("{}-wal", path.to_string_lossy()));
        let wal_sz = fs::metadata(&wal_path).map(|m| m.len() as i64).unwrap_or(0);
        main_sz + wal_sz
    }

    pub fn get_dir_size_bytes(dir: &Path) -> i64 {
        if !dir.exists() {
            return 0;
        }
        WalkDir::new(dir)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter_map(|e| e.metadata().ok())
            .filter(|m| m.is_file())
            .map(|m| m.len() as i64)
            .sum()
    }

    /// Safely checkpoint and copy catalog DB, thumbnails DB, settings.json, derivative cache,
    /// and in-app trash into `dest_dir` while databases remain open in WAL mode.
    pub fn migrate_data_to(&self, dest_dir: &Path) -> Result<usize, String> {
        fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
        let mut copied = 0usize;

        // 1. Flush & copy picasso_catalog.db atomically while holding conn lock
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            let dst_db = dest_dir.join("picasso_catalog.db");
            let _ = fs::remove_file(dest_dir.join("picasso_catalog.db-wal"));
            let _ = fs::remove_file(dest_dir.join("picasso_catalog.db-shm"));
            if self.db_path.exists() {
                fs::copy(&self.db_path, &dst_db)
                    .map_err(|e| format!("Failed to copy catalog index: {}", e))?;
                copied += 1;
            }
        }

        // 2. Flush & copy thumbnails.db atomically while holding thumb_conn lock
        {
            let tconn = self.thumb_conn.lock().map_err(|e| e.to_string())?;
            let _ = tconn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            let dst_thumb = dest_dir.join("thumbnails.db");
            let _ = fs::remove_file(dest_dir.join("thumbnails.db-wal"));
            let _ = fs::remove_file(dest_dir.join("thumbnails.db-shm"));
            if self.thumb_db_path.exists() {
                fs::copy(&self.thumb_db_path, &dst_thumb)
                    .map_err(|e| format!("Failed to copy thumbnail store: {}", e))?;
                copied += 1;
            }
        }

        // 3. Copy settings.json and optional cloud backup config/tokens
        if self.settings_path.exists() {
            fs::copy(&self.settings_path, dest_dir.join("settings.json"))
                .map_err(|e| format!("Failed to copy settings.json: {}", e))?;
            copied += 1;
        }
        for extra in ["cloud_backup_config.json", "cloud_backup_tokens.json"] {
            let src_extra = self.data_dir.join(extra);
            if src_extra.exists() {
                fs::copy(&src_extra, dest_dir.join(extra))
                    .map_err(|e| format!("Failed to copy {}: {}", extra, e))?;
                copied += 1;
            }
        }

        // 4. Copy derivatives_cache and in_app_trash directories
        copied += copy_dir_recursive(&self.cache_dir, &dest_dir.join("derivatives_cache"))?;
        copied += copy_dir_recursive(&self.trash_dir, &dest_dir.join("in_app_trash"))?;

        Ok(copied)
    }

    pub fn record_asset_backup(
        &self,
        asset_id: &str,
        provider: &str,
        remote_id: Option<&str>,
        remote_url: Option<&str>,
        remote_location: Option<&str>,
        backed_up_at: &str,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO asset_backups (asset_id, provider, remote_id, remote_url, remote_location, backed_up_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                asset_id,
                provider,
                remote_id,
                remote_url,
                remote_location,
                backed_up_at
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE assets
             SET backup_status = 'cloud',
                 backup_provider = ?1,
                 backed_up_at = ?2,
                 backup_remote_url = ?3
             WHERE id = ?4",
            params![provider, backed_up_at, remote_url, asset_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Persist ML or user-assigned subject classifications in a single atomic SQLite transaction.
    pub fn save_subject_classifications(
        &self,
        items: &[SubjectClassificationItem],
    ) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE assets
                     SET subject_category = ?1,
                         subject_confidence = ?2,
                         subject_source = ?3,
                         species_name = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(species_source, '') != 'user'
                             THEN NULL ELSE species_name END,
                         species_family = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(species_source, '') != 'user'
                             THEN NULL ELSE species_family END,
                         species_level = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(species_source, '') != 'user'
                             THEN NULL ELSE species_level END,
                         species_confidence = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(species_source, '') != 'user'
                             THEN NULL ELSE species_confidence END,
                         species_source = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(species_source, '') != 'user'
                             THEN NULL ELSE species_source END,
                         species_geo_region = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(species_source, '') != 'user'
                             THEN NULL ELSE species_geo_region END,
                         species_scanned = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(species_source, '') != 'user'
                             THEN 0 ELSE species_scanned END,
                         quality_scanned = CASE
                             WHEN COALESCE(subject_category, '') != ?1 AND COALESCE(quality_source, '') != 'user'
                             THEN 0 ELSE quality_scanned END
                     WHERE id = ?4",
                )
                .map_err(|e| e.to_string())?;
            for item in items {
                let cat = item.category.trim().to_ascii_lowercase();
                if !matches!(cat.as_str(), "birds" | "animals" | "people" | "landscape") {
                    continue;
                }
                let src = if item.source == "user" { "user" } else { "ml" };
                let conf = item.confidence.clamp(0.0, 1.0);
                let changed = stmt
                    .execute(params![cat, conf, src, &item.asset_id])
                    .map_err(|e| e.to_string())?;
                updated += changed;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    fn list_people_conn(conn: &Connection) -> Result<Vec<PersonCluster>, String> {
        let mut assets_by_person: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT fd.person_id, fd.asset_id
                     FROM face_detections fd
                     INNER JOIN assets a ON a.id = fd.asset_id
                     WHERE a.is_trashed = 0
                     ORDER BY fd.sharpness DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for (pid, aid) in rows.flatten() {
                let list = assets_by_person.entry(pid).or_default();
                if !list.iter().any(|x| x == &aid) {
                    list.push(aid);
                }
            }
        }

        let mut stmt = conn
            .prepare(
                "SELECT id, name, cover_asset_id, is_hidden, avatar_data_url,
                        COALESCE(best_sharpness, 0), COALESCE(is_named, 0)
                 FROM people
                 ORDER BY is_hidden ASC, is_named DESC, name ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let asset_ids = assets_by_person.remove(&id).unwrap_or_default();
                let asset_count = asset_ids.len() as i64;
                Ok(PersonCluster {
                    id,
                    name: r.get(1)?,
                    cover_asset_id: r.get(2)?,
                    is_hidden: r.get::<_, i32>(3)? != 0,
                    avatar_data_url: r.get(4)?,
                    best_sharpness: r.get(5)?,
                    is_named: r.get::<_, i32>(6)? != 0,
                    asset_count,
                    asset_ids,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut people: Vec<PersonCluster> = rows
            .filter_map(|r| r.ok())
            .filter(|p| p.asset_count > 0 || p.is_named)
            .collect();
        people.sort_by(|a, b| {
            a.is_hidden
                .cmp(&b.is_hidden)
                .then_with(|| b.is_named.cmp(&a.is_named))
                .then_with(|| b.asset_count.cmp(&a.asset_count))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(people)
    }

    pub fn list_people(&self) -> Result<Vec<PersonCluster>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        Self::list_people_conn(&conn)
    }

    /// Persist detected faces for one `people`-classified photo, cluster each face by 128-d ResNet
    /// embedding Euclidean distance (<= 0.54), and promote the sharpest in-focus face crop as avatar.
    pub fn save_asset_faces(
        &self,
        asset_id: &str,
        faces: &[DetectedFaceInput],
    ) -> Result<Vec<PersonCluster>, String> {
        const FACE_MATCH_THRESHOLD: f64 = 0.54;

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        // Clear prior detections for this asset cleanly (safe re-scan)
        tx.execute(
            "DELETE FROM face_detections WHERE asset_id = ?1",
            params![asset_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE assets SET face_scanned = 1 WHERE id = ?1",
            params![asset_id],
        )
        .map_err(|e| e.to_string())?;

        struct ClusterState {
            id: String,
            centroid: Vec<f64>,
            sample_count: usize,
            best_sharpness: f64,
        }

        let mut clusters: Vec<ClusterState> = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT p.id, p.centroid_json, COALESCE(p.best_sharpness, 0),
                            (SELECT COUNT(*) FROM face_detections fd WHERE fd.person_id = p.id)
                     FROM people p
                     WHERE p.is_hidden = 0",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, f64>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, cjson, best_sharp, cnt) in rows.flatten() {
                let centroid = cjson
                    .and_then(|s| serde_json::from_str::<Vec<f64>>(&s).ok())
                    .unwrap_or_default();
                clusters.push(ClusterState {
                    id,
                    centroid,
                    sample_count: cnt.max(0) as usize,
                    best_sharpness: best_sharp,
                });
            }
        }

        let mut next_person_num: usize = {
            let mut max_n = clusters.len();
            if let Ok(mut stmt) = tx.prepare("SELECT name FROM people") {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for name in rows.flatten() {
                        if let Some(rest) = name.strip_prefix("Person ") {
                            if let Ok(n) = rest.trim().parse::<usize>() {
                                if n > max_n {
                                    max_n = n;
                                }
                            }
                        }
                    }
                }
            }
            max_n + 1
        };

        // Never assign two faces in the SAME photo to the same person cluster
        let mut used_in_this_photo: HashSet<String> = HashSet::new();

        for face in faces {
            let mut best_idx: Option<usize> = None;
            let mut best_dist = FACE_MATCH_THRESHOLD;

            if !face.descriptor.is_empty() {
                for (idx, cl) in clusters.iter().enumerate() {
                    if used_in_this_photo.contains(&cl.id)
                        || cl.centroid.len() != face.descriptor.len()
                    {
                        continue;
                    }
                    let dist = euclidean_distance_vec(&cl.centroid, &face.descriptor);
                    if dist <= best_dist {
                        best_dist = dist;
                        best_idx = Some(idx);
                    }
                }
            }

            let person_id = if let Some(idx) = best_idx {
                let cl = &mut clusters[idx];
                // Update running centroid smoothly
                if !face.descriptor.is_empty() && cl.centroid.len() == face.descriptor.len() {
                    let prev_n = cl.sample_count.max(1) as f64;
                    let next_n = prev_n + 1.0;
                    for (c, v) in cl.centroid.iter_mut().zip(face.descriptor.iter()) {
                        *c = (*c * prev_n + *v) / next_n;
                    }
                    cl.sample_count += 1;
                    let cjson = serde_json::to_string(&cl.centroid).unwrap_or_default();
                    let _ = tx.execute(
                        "UPDATE people SET centroid_json = ?1 WHERE id = ?2",
                        params![cjson, &cl.id],
                    );
                }

                // Promote this face as the person's avatar if it is strictly sharper & in focus!
                if !face.face_crop_data_url.is_empty() && face.sharpness > cl.best_sharpness {
                    cl.best_sharpness = face.sharpness;
                    let _ = tx.execute(
                        "UPDATE people
                         SET avatar_data_url = ?1,
                             cover_asset_id = ?2,
                             best_sharpness = ?3
                         WHERE id = ?4",
                        params![&face.face_crop_data_url, asset_id, face.sharpness, &cl.id],
                    );
                }

                cl.id.clone()
            } else {
                let new_id = format!("p-{}", Uuid::new_v4());
                let new_name = format!("Person {}", next_person_num);
                next_person_num += 1;
                let cjson = if face.descriptor.is_empty() {
                    None
                } else {
                    serde_json::to_string(&face.descriptor).ok()
                };
                let avatar_opt = if face.face_crop_data_url.is_empty() {
                    None
                } else {
                    Some(face.face_crop_data_url.as_str())
                };
                tx.execute(
                    "INSERT INTO people (id, name, cover_asset_id, is_hidden, avatar_data_url, best_sharpness, centroid_json, is_named)
                     VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, 0)",
                    params![
                        &new_id,
                        &new_name,
                        asset_id,
                        avatar_opt,
                        face.sharpness,
                        cjson
                    ],
                )
                .map_err(|e| e.to_string())?;
                clusters.push(ClusterState {
                    id: new_id.clone(),
                    centroid: face.descriptor.clone(),
                    sample_count: 1,
                    best_sharpness: face.sharpness,
                });
                new_id
            };

            used_in_this_photo.insert(person_id.clone());

            let det_id = Uuid::new_v4().to_string();
            let bbox_json = serde_json::to_string(&face.bbox).unwrap_or_else(|_| "{}".to_string());
            let desc_json = serde_json::to_string(&face.descriptor).ok();
            tx.execute(
                "INSERT INTO face_detections (id, person_id, asset_id, bbox_json, descriptor_json, sharpness, confidence, face_crop_data_url)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    det_id,
                    &person_id,
                    asset_id,
                    bbox_json,
                    desc_json,
                    face.sharpness,
                    face.confidence,
                    &face.face_crop_data_url
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        // Remove any orphaned unnamed clusters that no longer have detections
        let _ = tx.execute(
            "DELETE FROM people
             WHERE is_named = 0
               AND NOT EXISTS (SELECT 1 FROM face_detections fd WHERE fd.person_id = people.id)",
            [],
        );

        let updated_people = Self::list_people_conn(&tx)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated_people)
    }

    pub fn rename_person(&self, person_id: &str, name: &str) -> Result<Vec<PersonCluster>, String> {
        let trimmed = name.trim();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        if trimmed.is_empty() {
            tx.execute(
                "UPDATE people SET name = 'Unnamed Person', is_named = 0 WHERE id = ?1",
                params![person_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "UPDATE people SET name = ?1, is_named = 1 WHERE id = ?2",
                params![trimmed, person_id],
            )
            .map_err(|e| e.to_string())?;
        }
        let updated = Self::list_people_conn(&tx)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn merge_people(
        &self,
        source_person_id: &str,
        target_person_id: &str,
    ) -> Result<Vec<PersonCluster>, String> {
        if source_person_id == target_person_id {
            return self.list_people();
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        tx.execute(
            "UPDATE face_detections SET person_id = ?1 WHERE person_id = ?2",
            params![target_person_id, source_person_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM people WHERE id = ?1",
            params![source_person_id],
        )
        .map_err(|e| e.to_string())?;

        // Recompute target's centroid and promote the sharpest face across all merged detections
        let dets: Vec<(String, Option<String>, f64, Option<String>)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT asset_id, descriptor_json, COALESCE(sharpness, 0), face_crop_data_url
                     FROM face_detections
                     WHERE person_id = ?1
                     ORDER BY sharpness DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![target_person_id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok()).collect()
        };

        let mut centroid_sum: Vec<f64> = Vec::new();
        let mut centroid_n = 0usize;
        for (_, desc_json, _, _) in &dets {
            if let Some(vec) = desc_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<Vec<f64>>(s).ok())
            {
                if centroid_sum.is_empty() {
                    centroid_sum = vec;
                    centroid_n = 1;
                } else if centroid_sum.len() == vec.len() {
                    for (a, b) in centroid_sum.iter_mut().zip(vec.iter()) {
                        *a += *b;
                    }
                    centroid_n += 1;
                }
            }
        }
        if centroid_n > 0 {
            for v in &mut centroid_sum {
                *v /= centroid_n as f64;
            }
            if let Ok(cjson) = serde_json::to_string(&centroid_sum) {
                let _ = tx.execute(
                    "UPDATE people SET centroid_json = ?1 WHERE id = ?2",
                    params![cjson, target_person_id],
                );
            }
        }

        if let Some((best_asset_id, _, best_sharp, best_crop)) =
            dets.iter().find(|(_, _, _, c)| c.as_deref().map(|s| !s.is_empty()).unwrap_or(false))
        {
            let _ = tx.execute(
                "UPDATE people
                 SET avatar_data_url = ?1,
                     cover_asset_id = ?2,
                     best_sharpness = ?3
                 WHERE id = ?4",
                params![best_crop.as_deref(), best_asset_id, *best_sharp, target_person_id],
            );
        }

        let updated = Self::list_people_conn(&tx)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn reset_face_scans(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE assets SET face_scanned = 0", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Persist bird & animal species/family identifications in one atomic SQLite transaction.
    pub fn save_species_classifications(
        &self,
        items: &[SpeciesClassificationItem],
    ) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE assets
                     SET species_name = ?1,
                         species_family = ?2,
                         species_level = ?3,
                         species_confidence = ?4,
                         species_source = ?5,
                         species_geo_region = ?6,
                         species_scanned = 1
                     WHERE id = ?7",
                )
                .map_err(|e| e.to_string())?;
            for item in items {
                let src = if item.source == "user" { "user" } else { "ml" };
                let clean_name = item
                    .species_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let clean_family = item
                    .species_family
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let clean_level = match item.species_level.as_deref() {
                    Some("species") => Some("species"),
                    Some("family") => Some("family"),
                    _ => clean_name.map(|_| "species"),
                };
                let clean_conf = item.confidence.map(|c| c.clamp(0.0, 1.0));
                let clean_geo = item
                    .geo_region
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let changed = stmt
                    .execute(params![
                        clean_name,
                        clean_family,
                        clean_level,
                        clean_conf,
                        clean_name.map(|_| src),
                        clean_geo,
                        &item.asset_id,
                    ])
                    .map_err(|e| e.to_string())?;
                updated += changed;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn reset_species_scans(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE assets
             SET species_scanned = 0
             WHERE COALESCE(species_source, '') != 'user'",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Persist ML subject/eye-focus image quality evaluations in one atomic SQLite transaction.
    pub fn save_quality_classifications(
        &self,
        items: &[QualityClassificationItem],
    ) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE assets
                     SET quality_tier = ?1,
                         quality_source = ?2,
                         quality_score = ?3,
                         eye_focus_score = ?4,
                         quality_reason = ?5,
                         quality_scanned = 1
                     WHERE id = ?6
                       AND (COALESCE(quality_source, '') != 'user' OR ?2 = 'user')",
                )
                .map_err(|e| e.to_string())?;
            for item in items {
                let tier = item.quality_tier.trim().to_ascii_lowercase();
                if !matches!(tier.as_str(), "hi" | "mid" | "low") {
                    continue;
                }
                let src = if item.source == "user" { "user" } else { "ai" };
                let score = item.quality_score.clamp(0.0, 100.0);
                let eye = item.eye_focus_score.map(|v| v.clamp(0.0, 100.0));
                let reason = item.reason.trim();
                let reason_opt = if reason.is_empty() { None } else { Some(reason) };
                let changed = stmt
                    .execute(params![tier, src, score, eye, reason_opt, &item.asset_id])
                    .map_err(|e| e.to_string())?;
                updated += changed;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn reset_quality_scans(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE assets
             SET quality_scanned = 0
             WHERE COALESCE(quality_source, '') != 'user'",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// F16: Hide or unhide a detected person cluster (e.g. background strangers).
    pub fn set_person_hidden(
        &self,
        person_id: &str,
        hidden: bool,
    ) -> Result<Vec<PersonCluster>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE people SET is_hidden = ?1 WHERE id = ?2",
            params![if hidden { 1 } else { 0 }, person_id],
        )
        .map_err(|e| e.to_string())?;
        Self::list_people_conn(&conn)
    }

    /// F16: Fetch normalized face regions (mwg-rs compatible) for an asset.
    pub fn get_face_regions_for_asset(&self, asset_id: &str) -> Vec<(String, f64, f64, f64, f64)> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT p.name, fd.bbox_x, fd.bbox_y, fd.bbox_w, fd.bbox_h
             FROM face_detections fd
             INNER JOIN people p ON p.id = fd.person_id
             WHERE fd.asset_id = ?1 AND p.is_hidden = 0 AND p.name != ''",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![asset_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, f64>(4)?,
            ))
        }) else {
            return Vec::new();
        };
        rows.filter_map(|r| r.ok()).collect()
    }

    /// F17 + F22: Quietly backfill perceptual dHash, dominant color swatch, and screenshot flag
    /// for already-indexed library photos using cached thumbnails in `thumbnails.db` (zero original disk reads).
    pub fn backfill_visual_index(&self, max_items: usize) -> usize {
        // Step 1: Flag screenshots on existing assets
        {
            if let Ok(mut conn) = self.conn.lock() {
                let candidates: Vec<(String, String, String, bool, i32, i32)> = {
                    let mut out = Vec::new();
                    if let Ok(mut stmt) = conn.prepare(
                        "SELECT a.id, a.file_name, a.media_type,
                                (e.camera_model IS NOT NULL OR e.camera_make IS NOT NULL) AS has_cam,
                                a.width, a.height
                         FROM assets a
                         LEFT JOIN asset_exif e ON e.asset_id = a.id
                         WHERE a.is_trashed = 0 AND COALESCE(a.is_screenshot, 0) = 0
                           AND a.media_type IN ('image', 'jpeg')",
                    ) {
                        if let Ok(rows) = stmt.query_map([], |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, i32>(3)? != 0,
                                r.get::<_, i32>(4)?,
                                r.get::<_, i32>(5)?,
                            ))
                        }) {
                            for item in rows.flatten() {
                                if media::detect_is_screenshot(
                                    &item.1, &item.2, item.3, item.4, item.5,
                                ) {
                                    out.push(item);
                                }
                            }
                        }
                    }
                    out
                };
                if !candidates.is_empty() {
                    if let Ok(tx) = conn.transaction() {
                        for (id, _, _, _, _, _) in candidates {
                            let _ = tx.execute(
                                "UPDATE assets SET is_screenshot = 1 WHERE id = ?1",
                                params![id],
                            );
                        }
                        let _ = tx.commit();
                    }
                }
            }
        }

        // Step 2: Backfill perceptual_hash & dominant_color from thumbnails.db
        let missing_ids: Vec<String> = {
            let Ok(conn) = self.conn.lock() else {
                return 0;
            };
            let Ok(mut stmt) = conn.prepare(
                "SELECT id FROM assets
                 WHERE is_trashed = 0
                   AND media_type != 'video'
                   AND (perceptual_hash IS NULL OR dominant_color IS NULL)
                 LIMIT ?1",
            ) else {
                return 0;
            };
            let Ok(rows) = stmt.query_map(params![max_items as i64], |r| r.get::<_, String>(0)) else {
                return 0;
            };
            rows.filter_map(|r| r.ok()).collect()
        };

        if missing_ids.is_empty() {
            return 0;
        }

        let mut blobs: Vec<(String, Vec<u8>)> = Vec::with_capacity(missing_ids.len());
        for id in &missing_ids {
            if let Some(bytes) = self.get_thumb_blob(id) {
                blobs.push((id.clone(), bytes));
            }
        }

        let computed: Vec<(String, String, String)> = blobs
            .iter()
            .filter_map(|(id, bytes)| {
                let (dhash, color) = media::compute_dhash_and_color_from_jpeg(bytes)?;
                Some((id.clone(), dhash, color))
            })
            .collect();

        if computed.is_empty() {
            return 0;
        }

        let mut updated = 0usize;
        if let Ok(mut conn) = self.conn.lock() {
            if let Ok(tx) = conn.transaction() {
                if let Ok(mut stmt) = tx.prepare_cached(
                    "UPDATE assets
                     SET perceptual_hash = COALESCE(perceptual_hash, ?1),
                         dominant_color = COALESCE(dominant_color, ?2)
                     WHERE id = ?3",
                ) {
                    for (id, dhash, color) in &computed {
                        if stmt.execute(params![dhash, color, id]).is_ok() {
                            updated += 1;
                        }
                    }
                }
                let _ = tx.commit();
            }
        }
        updated
    }

    /// F17: Find visually similar photos ranked by 64-bit perceptual dHash Hamming distance,
    /// dominant color match, and subject match.
    pub fn find_similar_assets(
        &self,
        target_asset_id: &str,
        limit: usize,
    ) -> Result<Vec<SimilarAssetResult>, String> {
        // Ensure visual index has populated recent assets from thumbnails.db
        let _ = self.backfill_visual_index(1200);

        let target_info: (Option<String>, Option<String>, Option<String>) = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT perceptual_hash, dominant_color, subject_category FROM assets WHERE id = ?1",
                params![target_asset_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| e.to_string())?
        };

        let (mut target_hash, mut target_color, target_subject) = target_info;
        if target_hash.is_none() {
            if let Some(bytes) = self.get_thumb_blob(target_asset_id) {
                if let Some((h, c)) = media::compute_dhash_and_color_from_jpeg(&bytes) {
                    target_hash = Some(h.clone());
                    target_color = Some(c.clone());
                    if let Ok(conn) = self.conn.lock() {
                        let _ = conn.execute(
                            "UPDATE assets SET perceptual_hash = ?1, dominant_color = ?2 WHERE id = ?3",
                            params![h, c, target_asset_id],
                        );
                    }
                }
            }
        }
        let Some(ref t_hash) = target_hash else {
            return Ok(Vec::new());
        };

        let candidates: Vec<(String, String, Option<String>, Option<String>)> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT id, perceptual_hash, dominant_color, subject_category
                     FROM assets
                     WHERE is_trashed = 0 AND id != ?1 AND perceptual_hash IS NOT NULL",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![target_asset_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok()).collect()
        };

        let mut scored: Vec<SimilarAssetResult> = candidates
            .into_iter()
            .filter_map(|(id, phash, color, subj)| {
                let dist = media::dhash_hamming_distance(t_hash, &phash)?;
                if dist > 22 {
                    return None;
                }
                let hash_sim = (1.0 - (dist as f64 / 64.0)).clamp(0.0, 1.0);
                let color_bonus = if target_color.is_some() && color == target_color {
                    0.08
                } else {
                    0.0
                };
                let subj_bonus = if target_subject.is_some() && subj == target_subject {
                    0.06
                } else {
                    0.0
                };
                let score = (hash_sim * 0.86 + color_bonus + subj_bonus).min(1.0);
                Some(SimilarAssetResult { asset_id: id, score })
            })
            .collect();

        scored.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        scored.truncate(limit.clamp(1, 200));
        Ok(scored)
    }

    /// F19 & F21: Batch update IPTC/XMP metadata fields and hierarchical tags,
    /// optionally writing standards-compliant `.xmp` sidecars without modifying originals.
    pub fn batch_update_metadata(&self, req: &BatchMetadataUpdateRequest) -> Result<usize, String> {
        if req.asset_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let clean_add_tags: Vec<String> = req
            .add_tags
            .iter()
            .map(|t| {
                t.split('>')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" > ")
            })
            .filter(|s| !s.is_empty())
            .collect();
        let clean_remove_tags: Vec<String> = req
            .remove_tags
            .iter()
            .map(|t| {
                t.split('>')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" > ")
            })
            .filter(|s| !s.is_empty())
            .collect();

        let mut updated = 0usize;
        {
            let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            for id in &req.asset_ids {
                if let Some(ref title) = req.title {
                    let v = title.trim();
                    let val = if v.is_empty() { None } else { Some(v) };
                    tx.execute("UPDATE assets SET title = ?1 WHERE id = ?2", params![val, id])
                        .map_err(|e| e.to_string())?;
                }
                if let Some(ref creator) = req.creator {
                    let v = creator.trim();
                    let val = if v.is_empty() { None } else { Some(v) };
                    tx.execute("UPDATE assets SET creator = ?1 WHERE id = ?2", params![val, id])
                        .map_err(|e| e.to_string())?;
                }
                if let Some(ref copyright) = req.copyright {
                    let v = copyright.trim();
                    let val = if v.is_empty() { None } else { Some(v) };
                    tx.execute("UPDATE assets SET copyright = ?1 WHERE id = ?2", params![val, id])
                        .map_err(|e| e.to_string())?;
                }
                if let Some(ref caption) = req.caption {
                    let v = caption.trim();
                    let val = if v.is_empty() { None } else { Some(v) };
                    tx.execute(
                        "INSERT INTO asset_ai_analysis (asset_id, caption, analyzed_at)
                         VALUES (?1, ?2, ?3)
                         ON CONFLICT(asset_id) DO UPDATE SET caption = excluded.caption",
                        params![id, val, now],
                    )
                    .map_err(|e| e.to_string())?;
                }
                for tag in &clean_add_tags {
                    let _ = tx.execute(
                        "INSERT OR IGNORE INTO asset_tags (asset_id, tag_path) VALUES (?1, ?2)",
                        params![id, tag],
                    );
                }
                for tag in &clean_remove_tags {
                    let _ = tx.execute(
                        "DELETE FROM asset_tags WHERE asset_id = ?1 AND lower(tag_path) = lower(?2)",
                        params![id, tag],
                    );
                }
                updated += 1;
            }
            tx.commit().map_err(|e| e.to_string())?;
        }

        if req.write_xmp {
            for id in &req.asset_ids {
                if let Ok(Some(asset)) = self.get_asset_by_id(id) {
                    let face_regions = self.get_face_regions_for_asset(id);
                    let _ = media::write_xmp_sidecar(
                        Path::new(&asset.file_path),
                        asset.title.as_deref(),
                        asset.ai_caption.as_deref(),
                        asset.creator.as_deref(),
                        asset.copyright.as_deref(),
                        &asset.tags,
                        if asset.rating > 0 { Some(asset.rating) } else { None },
                        &face_regions,
                    );
                }
            }
        }

        Ok(updated)
    }

    /// F23: Summarize archive integrity, missing/corrupted files, unbacked-up count, and missing EXIF dates.
    pub fn get_archive_health_summary(&self) -> Result<ArchiveHealthSummary, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let total_assets: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM assets WHERE is_trashed = 0",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;
        let verified_count: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM integrity_check_logs l
                 INNER JOIN assets a ON a.id = l.asset_id
                 WHERE a.is_trashed = 0 AND l.status = 'ok'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;
        let missing_count: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM integrity_check_logs l
                 INNER JOIN assets a ON a.id = l.asset_id
                 WHERE a.is_trashed = 0 AND l.status = 'missing'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;
        let corrupted_count: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM integrity_check_logs l
                 INNER JOIN assets a ON a.id = l.asset_id
                 WHERE a.is_trashed = 0 AND l.status = 'corrupted'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;
        let unbacked_up_count: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM assets
                 WHERE is_trashed = 0 AND COALESCE(backup_status, '') != 'cloud'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;
        let missing_exif_date_count: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM assets
                 WHERE is_trashed = 0 AND captured_at IS NULL AND effective_date_override IS NULL",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;
        let last_checked_at: Option<String> = conn
            .query_row("SELECT MAX(checked_at) FROM integrity_check_logs", [], |r| {
                r.get(0)
            })
            .ok()
            .flatten();

        let mut issues = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT l.asset_id, a.file_name, a.file_path, l.status, l.checked_at, l.details
             FROM integrity_check_logs l
             INNER JOIN assets a ON a.id = l.asset_id
             WHERE a.is_trashed = 0 AND l.status IN ('missing', 'corrupted')
             ORDER BY CASE l.status WHEN 'corrupted' THEN 0 ELSE 1 END, l.checked_at DESC
             LIMIT 100",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok(ArchiveHealthIssue {
                    asset_id: r.get(0)?,
                    file_name: r.get(1)?,
                    file_path: r.get(2)?,
                    status: r.get(3)?,
                    checked_at: r.get(4)?,
                    details: r.get(5)?,
                })
            }) {
                issues = rows.filter_map(|r| r.ok()).collect();
            }
        }

        Ok(ArchiveHealthSummary {
            total_assets,
            verified_count,
            missing_count,
            corrupted_count,
            unbacked_up_count,
            missing_exif_date_count,
            last_checked_at,
            issues,
        })
    }

    /// Delete the given asset IDs from SQLite, reclaim thumbnails from `thumbnails.db`,
    /// remove cached preview derivatives, and prune orphaned empty burst groups / unnamed people.
    pub fn delete_assets_cleanup(&self, asset_ids: &[String]) -> Result<usize, String> {
        if asset_ids.is_empty() {
            return Ok(0);
        }
        let mut deleted = 0usize;
        {
            let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            let mut affected_bursts: HashSet<String> = HashSet::new();
            {
                let mut bg_stmt = tx
                    .prepare_cached("SELECT burst_group_id FROM assets WHERE id = ?1")
                    .map_err(|e| e.to_string())?;
                for id in asset_ids {
                    if let Ok(Some(Some(bg))) =
                        bg_stmt.query_row(params![id], |r| r.get::<_, Option<String>>(0)).optional()
                    {
                        affected_bursts.insert(bg);
                    }
                }
            }
            {
                let mut stmt = tx
                    .prepare_cached("DELETE FROM assets WHERE id = ?1")
                    .map_err(|e| e.to_string())?;
                for id in asset_ids {
                    deleted += stmt.execute(params![id]).unwrap_or(0);
                }
            }
            if deleted > 0 {
                // Only update burst groups that actually lost a member (O(affected), not full table!)
                for bg_id in affected_bursts {
                    let rem: i64 = tx
                        .query_row(
                            "SELECT COUNT(*) FROM assets WHERE burst_group_id = ?1 AND is_trashed = 0",
                            params![&bg_id],
                            |r| r.get(0),
                        )
                        .unwrap_or(0);
                    if rem < 2 {
                        let _ = tx.execute(
                            "UPDATE assets SET burst_group_id = NULL WHERE burst_group_id = ?1",
                            params![&bg_id],
                        );
                        let _ = tx.execute("DELETE FROM burst_groups WHERE id = ?1", params![&bg_id]);
                    } else {
                        let _ = tx.execute(
                            "UPDATE burst_groups SET asset_count = ?1 WHERE id = ?2",
                            params![rem, &bg_id],
                        );
                    }
                }
                // Clean up unnamed people clusters with zero remaining face detections
                let _ = tx.execute(
                    "DELETE FROM people
                     WHERE COALESCE(is_named, 0) = 0
                       AND NOT EXISTS (SELECT 1 FROM face_detections fd WHERE fd.person_id = people.id)",
                    [],
                );
            }
            tx.commit().map_err(|e| e.to_string())?;
        }

        if deleted > 0 {
            if let Ok(mut tconn) = self.thumb_conn.lock() {
                if let Ok(tx) = tconn.transaction() {
                    if let Ok(mut stmt) = tx.prepare_cached("DELETE FROM thumbs WHERE asset_id = ?1") {
                        for id in asset_ids {
                            let _ = stmt.execute(params![id]);
                        }
                    }
                    let _ = tx.commit();
                }
            }
            for sub in ["preview_hq", "actual_raw", "preview"] {
                let preview_dir = self.cache_dir.join(sub);
                for id in asset_ids {
                    let p = preview_dir.join(format!("{}.jpg", id));
                    if p.exists() {
                        let _ = fs::remove_file(p);
                    }
                }
            }
        }
        Ok(deleted)
    }

    /// Remove indexed non-trashed assets matching any of the given removed file OR directory paths.
    /// Uses fast O(log N) exact path lookup first, falling back to normalized / folder-descendant matching
    /// scoped to `folder_id` so watcher events never full-scan the catalog or block thumbnail rendering.
    pub fn remove_assets_by_paths(
        &self,
        folder_id: Option<&str>,
        removed_paths: &[PathBuf],
    ) -> Result<usize, String> {
        let mut exact_candidates: Vec<String> = Vec::new();
        let mut removed_keys: Vec<String> = Vec::new();
        let mut dir_prefixes: Vec<String> = Vec::new();

        for p in removed_paths {
            if p.exists() {
                continue;
            }
            // Fast-skip known non-media file extensions (e.g. .tmp, .db, .ini, .xmp, .log)
            if p.extension().is_some() && media::classify_media(p).is_none() {
                continue;
            }
            let raw = p.to_string_lossy().to_string();
            let norm = normalize_path_key(&raw);
            if norm.is_empty() {
                continue;
            }
            exact_candidates.push(raw);
            if p.extension().is_none() {
                let pref = if norm.ends_with('/') {
                    norm.clone()
                } else {
                    format!("{}/", norm)
                };
                dir_prefixes.push(pref);
            }
            removed_keys.push(norm);
        }

        if removed_keys.is_empty() {
            return Ok(0);
        }

        // Fast O(log N) path via UNIQUE index on `assets.file_path` when only media files were removed
        let mut matched_ids: Vec<String> = Vec::new();
        if dir_prefixes.is_empty() {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare_cached("SELECT id FROM assets WHERE file_path = ?1 AND is_trashed = 0")
                .map_err(|e| e.to_string())?;
            for raw in &exact_candidates {
                if let Ok(Some(id)) = stmt.query_row(params![raw], |r| r.get::<_, String>(0)).optional() {
                    matched_ids.push(id);
                }
            }
            if matched_ids.len() == exact_candidates.len() {
                drop(stmt);
                drop(conn);
                return self.delete_assets_cleanup(&matched_ids);
            }
        }

        // Fallback for Windows casing / `\\?\` prefix differences or deleted subfolders (scoped to folder_id)
        let removed_set: HashSet<&str> = removed_keys.iter().map(|s| s.as_str()).collect();
        let matched_set: HashSet<String> = matched_ids.iter().cloned().collect();
        let extra_ids: Vec<String> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let rows_vec: Vec<(String, String)> = if let Some(fid) = folder_id {
                let mut stmt = conn
                    .prepare("SELECT id, file_path FROM assets WHERE folder_id = ?1 AND is_trashed = 0")
                    .map_err(|e| e.to_string())?;
                let mapped = stmt
                    .query_map(params![fid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                mapped.filter_map(|r| r.ok()).collect()
            } else {
                let mut stmt = conn
                    .prepare("SELECT id, file_path FROM assets WHERE is_trashed = 0")
                    .map_err(|e| e.to_string())?;
                let mapped = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                mapped.filter_map(|r| r.ok()).collect()
            };
            let mut ids = Vec::new();
            for (id, fp) in rows_vec {
                if matched_set.contains(&id) {
                    continue;
                }
                let norm = normalize_path_key(&fp);
                if removed_set.contains(norm.as_str())
                    || dir_prefixes.iter().any(|pref| norm.starts_with(pref))
                {
                    if !Path::new(&fp).exists() {
                        ids.push(id);
                    }
                }
            }
            ids
        };

        matched_ids.extend(extra_ids);
        self.delete_assets_cleanup(&matched_ids)
    }

    /// Gently reconcile the SQLite catalog against disk across currently online library folders,
    /// pruning any indexed non-trashed assets whose files were removed outside the app.
    /// Runs sequentially with short yields (NEVER saturates the global Rayon pool used by `media://`
    /// thumbnails) and strictly preserves offline/unplugged external drives.
    pub fn reconcile_removed_files(&self) -> Result<usize, String> {
        if RECONCILE_IN_PROGRESS
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(0);
        }
        let res = self.reconcile_removed_files_inner();
        RECONCILE_IN_PROGRESS.store(false, Ordering::SeqCst);
        res
    }

    fn reconcile_removed_files_inner(&self) -> Result<usize, String> {
        let online_folder_ids: Vec<String> = {
            let folders = self.list_folders()?;
            folders
                .into_iter()
                .filter(|f| Path::new(&f.root_path).exists())
                .map(|f| f.id)
                .collect()
        };
        if online_folder_ids.is_empty() {
            return Ok(0);
        }

        let mut missing_ids: Vec<String> = Vec::new();
        for fid in &online_folder_ids {
            let candidates: Vec<(String, String)> = {
                let conn = self.conn.lock().map_err(|e| e.to_string())?;
                let mut stmt = conn
                    .prepare("SELECT id, file_path FROM assets WHERE folder_id = ?1 AND is_trashed = 0")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![fid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                rows.filter_map(|r| r.ok()).collect()
            };

            // Gentle sequential check with yields every 400 files so disk I/O and Rayon stay 100% free for thumbnails
            for (idx, (id, fp)) in candidates.into_iter().enumerate() {
                if !Path::new(&fp).exists() {
                    missing_ids.push(id);
                }
                if idx % 400 == 399 {
                    std::thread::sleep(std::time::Duration::from_millis(2));
                }
            }
        }

        if missing_ids.is_empty() {
            return Ok(0);
        }
        self.delete_assets_cleanup(&missing_ids)
    }
}

fn euclidean_distance_vec(a: &[f64], b: &[f64]) -> f64 {
    let sum_sq: f64 = a
        .iter()
        .zip(b.iter())
        .map(|(x, y)| {
            let d = x - y;
            d * d
        })
        .sum();
    sum_sq.sqrt()
}

const ASSET_SELECT_SQL: &str = "SELECT a.id, a.folder_id, a.stack_id, a.paired_raw_path, a.burst_group_id,
        bg.asset_count AS burst_count,
        a.derived_from_asset_id, a.file_path, a.file_name, a.mime_type, a.media_type,
        a.is_embedded_jpeg_fallback, a.duration_ms, a.file_size_bytes, a.sha256_hash,
        a.perceptual_hash, a.quality_tier, a.quality_source, a.width, a.height, a.orientation,
        a.captured_at, a.file_created_at, a.file_modified_at,
        COALESCE(a.effective_date_override, a.effective_date) AS eff_date,
        a.effective_date_override, a.effective_date_source,
        a.location_lat, a.location_lon, a.location_source, a.location_place_name,
        a.is_favorite, a.rating, a.flag, a.color_label,
        a.is_trashed, a.trashed_from_path, a.trashed_at,
        e.camera_make, e.camera_model, e.lens_model, e.focal_length_mm,
        e.aperture_f, e.shutter_speed, e.iso, e.gps_lat, e.gps_lon, e.color_space, e.icc_profile_name,
        ed.edit_json,
        ai.primary_subject, ai.caption, ai.keywords_json, ai.focus_reason,
        a.backup_status, a.backup_provider, a.backed_up_at, a.backup_remote_url,
        a.subject_category, a.subject_confidence, a.subject_source, COALESCE(a.face_scanned, 0),
        a.species_name, a.species_family, a.species_level, a.species_confidence,
        a.species_source, a.species_geo_region, COALESCE(a.species_scanned, 0),
        a.quality_score, a.eye_focus_score, a.quality_reason, COALESCE(a.quality_scanned, 0),
        a.dominant_color, COALESCE(a.is_screenshot, 0), a.title, a.creator, a.copyright, a.ocr_text
 FROM assets a
 LEFT JOIN burst_groups bg ON bg.id = a.burst_group_id
 LEFT JOIN asset_exif e ON e.asset_id = a.id
 LEFT JOIN asset_edits ed ON ed.asset_id = a.id
 LEFT JOIN asset_ai_analysis ai ON ai.asset_id = a.id";

fn row_to_asset(r: &rusqlite::Row<'_>) -> rusqlite::Result<Asset> {
    let edit_json: Option<String> = r.get(49)?;
    let edit = edit_json.and_then(|s| serde_json::from_str::<AssetEdit>(&s).ok());
    let kw_json: Option<String> = r.get(52)?;
    let ai_keywords = kw_json
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default();

    let cam_make: Option<String> = r
        .get::<_, Option<String>>(38)?
        .and_then(|s| media::clean_exif_string(&s));
    let cam_model: Option<String> = r
        .get::<_, Option<String>>(39)?
        .and_then(|s| media::clean_exif_string(&s));
    let lens_model: Option<String> = r
        .get::<_, Option<String>>(40)?
        .and_then(|s| media::clean_exif_string(&s));
    let exif = if cam_model.is_some() || lens_model.is_some() {
        Some(AssetExif {
            camera_make: cam_make,
            camera_model: cam_model,
            lens_model,
            focal_length_mm: r.get(41)?,
            aperture_f: r.get(42)?,
            shutter_speed: r.get(43)?,
            iso: r.get(44)?,
            gps_lat: r.get(45)?,
            gps_lon: r.get(46)?,
            color_space: r.get(47)?,
            icc_profile_name: r.get(48)?,
        })
    } else {
        None
    };

    Ok(Asset {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        stack_id: r.get(2)?,
        paired_raw_path: r.get(3)?,
        burst_group_id: r.get(4)?,
        burst_count: r.get(5)?,
        derived_from_asset_id: r.get(6)?,
        file_path: r.get(7)?,
        file_name: r.get(8)?,
        mime_type: r.get(9)?,
        media_type: r.get(10)?,
        is_embedded_jpeg_fallback: r.get::<_, i32>(11)? != 0,
        duration_ms: r.get(12)?,
        file_size_bytes: r.get(13)?,
        sha256_hash: r.get(14)?,
        perceptual_hash: r.get(15)?,
        quality_tier: r.get(16)?,
        quality_source: r.get(17)?,
        quality_score: r.get(69)?,
        eye_focus_score: r.get(70)?,
        quality_reason: r.get(71)?,
        quality_scanned: r.get::<_, i32>(72)? != 0,
        width: r.get(18)?,
        height: r.get(19)?,
        orientation: r.get(20)?,
        captured_at: r.get(21)?,
        file_created_at: r.get(22)?,
        file_modified_at: r.get(23)?,
        effective_date: r.get(24)?,
        effective_date_override: r.get(25)?,
        effective_date_source: r.get(26)?,
        location_lat: r.get(27)?,
        location_lon: r.get(28)?,
        location_source: r.get(29)?,
        location_place_name: r.get(30)?,
        is_favorite: r.get::<_, i32>(31)? != 0,
        rating: r.get(32)?,
        flag: r.get(33)?,
        color_label: r.get(34)?,
        is_trashed: r.get::<_, i32>(35)? != 0,
        trashed_from_path: r.get(36)?,
        trashed_at: r.get(37)?,
        duplicate_count: 0,
        backup_status: r.get(54)?,
        backup_provider: r.get(55)?,
        backed_up_at: r.get(56)?,
        backup_remote_url: r.get(57)?,
        subject_category: r.get(58)?,
        subject_confidence: r.get(59)?,
        subject_source: r.get(60)?,
        face_scanned: r.get::<_, i32>(61)? != 0,
        species_name: r.get(62)?,
        species_family: r.get(63)?,
        species_level: r.get(64)?,
        species_confidence: r.get(65)?,
        species_source: r.get(66)?,
        species_geo_region: r.get(67)?,
        species_scanned: r.get::<_, i32>(68)? != 0,
        exif,
        edit,
        ai_subject: r.get(50)?,
        ai_caption: r.get(51)?,
        ai_keywords,
        ai_focus_reason: r.get(53)?,
        people_names: vec![],
        dominant_color: r.get(73)?,
        is_screenshot: r.get::<_, i32>(74)? != 0,
        title: r.get(75)?,
        creator: r.get(76)?,
        copyright: r.get(77)?,
        ocr_text: r.get(78)?,
        tags: vec![],
    })
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<usize, String> {
    if !src.exists() {
        return Ok(0);
    }
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let mut count = 0usize;
    for entry in WalkDir::new(src).into_iter().filter_map(|e| e.ok()) {
        let src_path = entry.path();
        let Ok(rel) = src_path.strip_prefix(src) else {
            continue;
        };
        if rel.as_os_str().is_empty() {
            continue;
        }
        let dst_path = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&dst_path).map_err(|e| e.to_string())?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = dst_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::copy(src_path, &dst_path)
                .map_err(|e| format!("Failed to copy {}: {}", src_path.display(), e))?;
            count += 1;
        }
    }
    Ok(count)
}
