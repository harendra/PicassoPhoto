use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    pub id: String,
    pub root_path: String,
    pub name: String,
    pub is_recursive: bool,
    pub watch_enabled: bool,
    pub exclude_from_duplicate_alerts: bool,
    pub last_scanned_at: Option<String>,
    pub status: String, // active | offline | scanning
    pub asset_count: i64,
    pub cover_asset_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubfolderSummary {
    pub path: String,
    pub name: String,
    pub asset_count: i64,
    pub cover_asset_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssetEdit {
    pub rotate_deg: i32,
    pub flip_h: bool,
    pub flip_v: bool,
    pub straighten_deg: f64,
    pub crop_x: Option<f64>,
    pub crop_y: Option<f64>,
    pub crop_w: Option<f64>,
    pub crop_h: Option<f64>,
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub temperature: f64,
    pub auto_tone: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetExif {
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub focal_length_mm: Option<f64>,
    pub aperture_f: Option<f64>,
    pub shutter_speed: Option<String>,
    pub iso: Option<i32>,
    pub gps_lat: Option<f64>,
    pub gps_lon: Option<f64>,
    pub color_space: Option<String>,
    pub icc_profile_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub folder_id: String,
    pub stack_id: Option<String>,
    pub paired_raw_path: Option<String>,
    pub burst_group_id: Option<String>,
    pub burst_count: Option<i64>,
    pub derived_from_asset_id: Option<String>,
    pub file_path: String,
    pub file_name: String,
    pub mime_type: String,
    pub media_type: String, // raw | jpeg | image | video
    pub is_embedded_jpeg_fallback: bool,
    pub duration_ms: Option<i64>,
    pub file_size_bytes: i64,
    pub sha256_hash: String,
    pub perceptual_hash: Option<String>,
    pub quality_tier: String,   // hi | mid | low | unrated
    pub quality_source: String, // ai | local | user
    pub quality_score: Option<f64>,
    pub eye_focus_score: Option<f64>,
    pub quality_reason: Option<String>,
    pub quality_scanned: bool,
    pub width: i32,
    pub height: i32,
    pub orientation: i32,
    pub captured_at: Option<String>,
    pub file_created_at: Option<String>,
    pub file_modified_at: Option<String>,
    pub effective_date: String,
    pub effective_date_override: Option<String>,
    pub effective_date_source: String, // exif | created | modified | user_shift
    pub location_lat: Option<f64>,
    pub location_lon: Option<f64>,
    pub location_source: Option<String>, // exif | user
    pub location_place_name: Option<String>,
    pub is_favorite: bool,
    pub rating: i32,
    pub flag: String, // none | pick | reject
    pub color_label: Option<String>,
    pub is_trashed: bool,
    pub trashed_from_path: Option<String>,
    pub trashed_at: Option<String>,
    pub duplicate_count: i64,
    pub backup_status: Option<String>,
    pub backup_provider: Option<String>,
    pub backed_up_at: Option<String>,
    pub backup_remote_url: Option<String>,
    pub subject_category: Option<String>, // birds | animals | people | landscape
    pub subject_confidence: Option<f64>,
    pub subject_source: Option<String>, // ml | user
    pub face_scanned: bool,
    pub species_name: Option<String>, // Exact species name (high confidence) or fallback family name
    pub species_family: Option<String>, // Common family / group fallback (e.g. Warbler, Gull, Swan)
    pub species_level: Option<String>, // species | family
    pub species_confidence: Option<f64>,
    pub species_source: Option<String>, // ml | user
    pub species_geo_region: Option<String>, // Biogeographic region used when available
    pub species_scanned: bool,
    pub exif: Option<AssetExif>,
    pub edit: Option<AssetEdit>,
    pub ai_subject: Option<String>,
    pub ai_caption: Option<String>,
    pub ai_keywords: Vec<String>,
    pub ai_focus_reason: Option<String>,
    pub people_names: Vec<String>,
    pub dominant_color: Option<String>,
    pub is_screenshot: bool,
    pub title: Option<String>,
    pub creator: Option<String>,
    pub copyright: Option<String>,
    pub ocr_text: Option<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineBucket {
    pub year: i32,
    pub month: i32,
    pub day: i32,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetQueryParams {
    pub folder_id: Option<String>,
    pub subfolder_path: Option<String>,
    pub album_id: Option<String>,
    pub person_id: Option<String>,
    pub search_query: Option<String>,
    pub quality_tier: Option<String>,
    pub favorite_only: Option<bool>,
    pub min_rating: Option<i32>,
    pub flag: Option<String>,
    pub media_type: Option<String>,
    pub group_bursts: Option<bool>,
    pub date_group_order: Option<String>, // desc | asc
    pub intra_day_order: Option<String>,  // asc | desc
    pub include_trashed: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub source_drive: String,
    pub target_root_path: String,
    pub folder_structure: String, // YYYY/MM/DD | album/YYYYMMDD | album/YYYY/MM/DD
    pub album_name: Option<String>,
    pub media_types: Vec<String>,
    pub skip_duplicates: bool,
    #[serde(default = "default_true")]
    pub add_to_library: bool,
    pub fallback_lat: Option<f64>,
    pub fallback_lon: Option<f64>,
    pub fallback_place_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedCameraCard {
    pub path: String,
    pub label: String,
    pub drive_root: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSourcePreview {
    pub source_path: String,
    pub total_photos: usize,
    pub raw_count: usize,
    pub jpeg_count: usize,
    pub total_videos: usize,
    pub total_files: usize,
    pub total_bytes: u64,
    pub new_photos: usize,
    pub new_videos: usize,
    pub new_files: usize,
    pub new_bytes: u64,
    pub duplicate_count: usize,
    pub duplicate_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDestinationCheck {
    pub is_in_library: bool,
    pub covering_folder_name: Option<String>,
    pub album_exists: bool,
    pub existing_album_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgressEvent {
    pub job_id: String,
    pub source_drive: String,
    pub target_root_path: String,
    pub album_name: Option<String>,
    pub add_to_library: bool,
    pub phase: String, // scanning | copying | indexing | done | cancelled
    pub total_files: usize,
    pub processed_files: usize,
    pub remaining_files: usize,
    pub copied_count: usize,
    pub skipped_duplicates: usize,
    pub geotagged_count: usize,
    pub error_count: usize,
    pub total_bytes: u64,
    pub copied_bytes: u64,
    pub bytes_per_sec: u64,
    pub eta_seconds: Option<u64>,
    pub elapsed_seconds: u64,
    pub current_file: String,
    pub current_dest_path: String,
    pub current_media_type: String,
    pub recent_files: Vec<String>,
    pub errors: Vec<String>,
    pub started_at: String,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported_count: usize,
    pub skipped_duplicates: usize,
    pub geotagged_count: usize,
    pub target_folder: String,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResizeRequest {
    pub asset_ids: Vec<String>,
    pub destination_dir: String,
    #[serde(default)]
    pub new_subfolder_name: Option<String>,
    #[serde(default)]
    pub max_longest_edge: Option<u32>,
    #[serde(default)]
    pub max_width: Option<u32>,
    #[serde(default)]
    pub max_height: Option<u32>,
    #[serde(default)]
    pub scale_percent: Option<f64>,
    #[serde(default)]
    pub resampling_method: Option<String>, // lanczos3 | catmull_rom | mitchell | area
    #[serde(default)]
    pub output_sharpening: Option<bool>,
    pub format: String, // jpeg | webp | png | tiff
    pub quality: u8,
    #[serde(default)]
    pub target_max_kb: Option<u64>,
    #[serde(default)]
    pub watermark_text: Option<String>,
    #[serde(default)]
    pub watermark_image_path: Option<String>,
    #[serde(default)]
    pub watermark_position: Option<String>, // 9-point anchor or tiled
    #[serde(default)]
    pub watermark_opacity: Option<f32>,
    #[serde(default)]
    pub filename_suffix: Option<String>,
    #[serde(default)]
    pub conflict_policy: Option<String>, // rename | skip | overwrite
    pub prevent_upscale: bool,
    pub preserve_exif: bool,
    pub strip_gps_only: bool,
    pub suppress_duplicate_alerts: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub completed: usize,
    pub total: usize,
    pub current_file: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResizeResult {
    pub exported_count: usize,
    pub destination_dir: String,
    pub output_files: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashPreview {
    pub asset_ids: Vec<String>,
    pub total_files: usize,
    pub total_bytes: i64,
    pub destination_kind: String, // os_recycle_bin | in_app_trash | mixed
    pub sample_names: Vec<String>,
    pub quality_breakdown: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashExecuteRequest {
    pub asset_ids: Vec<String>,
    pub include_raw_jpeg_pairs: bool,
    pub confirmed_by_user: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashExecuteResult {
    pub trashed_count: usize,
    pub reclaimed_bytes: i64,
    pub used_in_app_trash: usize,
    pub used_os_recycle_bin: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStats {
    pub total_assets: i64,
    pub total_bytes: i64,
    pub raw_count: i64,
    pub jpeg_count: i64,
    pub video_count: i64,
    pub duplicate_groups: i64,
    pub reclaimable_duplicate_bytes: i64,
    pub by_camera: Vec<StatBucket>,
    pub by_lens: Vec<StatBucket>,
    pub by_year: Vec<StatBucket>,
    pub by_quality: Vec<StatBucket>,
    pub cache_bytes: i64,
    pub cache_limit_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatBucket {
    pub label: String,
    pub count: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveStorageInfo {
    pub id: String,
    pub label: String,
    pub mount_path: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
    pub is_library_drive: bool,
    pub is_removable: bool,
    pub library_folder_names: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStorageInfo {
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
    pub library_drives_total_bytes: u64,
    pub library_drives_available_bytes: u64,
    pub drives: Vec<DriveStorageInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub group_id: String,
    pub match_type: String,
    pub similarity_score: f64,
    pub status: String,
    pub members: Vec<Asset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalProgram {
    pub id: String,
    pub name: String,
    pub executable_path: String,
    pub cli_args_template: Option<String>,
    pub shortcut_key: Option<String>,
    pub is_default: bool,
    pub stack_file_preference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub is_smart: bool,
    pub smart_rules_json: Option<String>,
    pub asset_count: i64,
    pub cover_asset_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonCluster {
    pub id: String,
    pub name: String,
    pub is_named: bool,
    pub asset_count: i64,
    pub asset_ids: Vec<String>,
    pub cover_asset_id: Option<String>,
    pub avatar_data_url: Option<String>,
    pub best_sharpness: f64,
    pub is_hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceBbox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedFaceInput {
    pub bbox: FaceBbox,
    pub descriptor: Vec<f64>,
    pub sharpness: f64,
    pub confidence: f64,
    pub face_crop_data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupTarget {
    pub id: String,
    pub name: String,
    pub target_type: String, // local_disk | nas | s3 | gcs | gdrive | onedrive | dropbox
    pub destination_uri: String,
    pub encryption_enabled: bool,
    pub preserve_structure: bool,
    pub last_backup_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AIProviderConfig {
    pub id: String,
    pub provider_type: String, // gemini | openai | claude
    pub display_name: String,
    pub model_name: String,
    pub is_default: bool,
    pub write_xmp_sidecar: bool,
    pub has_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsDeltaEvent {
    pub event_type: String, // added | modified | deleted | rescan
    pub folder_id: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    pub folder_id: String,
    pub folder_name: String,
    pub scanned_count: usize,
    pub total_discovered: usize,
    pub current_file: String,
    pub last_asset_id: Option<String>,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedExternalProgram {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UserSettings {
    pub theme: Option<String>,
    pub scroll_wheel_mode: Option<String>,
    pub grid_layout: Option<String>,
    pub thumb_size: Option<u32>,
    pub cache_limit_gb: Option<f64>,
    pub group_bursts: Option<bool>,
    pub onboarding_completed: Option<bool>,
    pub pending_add_folder: Option<String>,
    pub pending_open_file: Option<String>,
    #[serde(default)]
    pub external_programs: Option<Vec<SavedExternalProgram>>,
    #[serde(default)]
    pub last_import_dest_dir: Option<String>,
    #[serde(default)]
    pub auto_advance_culling: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenMediaFileResult {
    pub asset: Asset,
    pub folder: LibraryFolder,
    pub added_folder_to_library: bool,
    pub added_photo_to_index: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageConfigInfo {
    pub active_data_dir: String,
    pub default_data_dir: String,
    pub configured_data_dir: Option<String>,
    pub is_custom: bool,
    pub is_portable: bool,
    pub restart_required: bool,
    pub catalog_db_path: String,
    pub thumbs_db_path: String,
    pub settings_file_path: String,
    pub cache_dir_path: String,
    pub trash_dir_path: String,
    pub catalog_bytes: i64,
    pub thumbs_bytes: i64,
    pub cache_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetDataDirResult {
    pub config: StorageConfigInfo,
    pub migrated_files: usize,
    pub restart_required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBackupConfig {
    /// Active preset destination: "google_drive" | "google_photos" | null
    pub active_provider: Option<String>,
    /// Shared Google Cloud OAuth 2.0 Desktop App Client ID (custom override if set)
    pub google_client_id: String,
    /// True if a Google OAuth Client Secret is available (bundled or custom)
    pub has_client_secret: bool,
    /// True when using the app's built-in 1-click Google Sign-In credentials
    pub using_bundled_oauth: bool,
    /// Google Drive mode: "oauth_api" | "desktop_folder"
    pub drive_mode: String,
    pub drive_connected: bool,
    pub drive_account_email: Option<String>,
    pub drive_folder_name: String,
    pub drive_folder_id: Option<String>,
    pub drive_local_sync_dir: Option<String>,
    pub drive_organize_by_date: bool,
    /// Google Photos settings
    pub photos_connected: bool,
    pub photos_account_email: Option<String>,
    pub photos_album_name: String,
    pub photos_album_id: Option<String>,
}

impl Default for CloudBackupConfig {
    fn default() -> Self {
        Self {
            active_provider: None,
            google_client_id: String::new(),
            has_client_secret: true,
            using_bundled_oauth: true,
            drive_mode: "oauth_api".to_string(),
            drive_connected: false,
            drive_account_email: None,
            drive_folder_name: "PicassoPhoto Backup".to_string(),
            drive_folder_id: None,
            drive_local_sync_dir: None,
            drive_organize_by_date: true,
            photos_connected: false,
            photos_account_email: None,
            photos_album_name: "PicassoPhoto Backup".to_string(),
            photos_album_id: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBackupConfigUpdate {
    pub active_provider: Option<String>,
    pub google_client_id: Option<String>,
    /// Pass Some(non_empty) to update secret, Some("") to clear, or None to keep unchanged
    pub google_client_secret: Option<String>,
    pub drive_mode: Option<String>,
    pub drive_folder_name: Option<String>,
    pub drive_local_sync_dir: Option<String>,
    pub drive_organize_by_date: Option<bool>,
    pub photos_album_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupTestResult {
    pub ok: bool,
    pub provider: String,
    pub message: String,
    pub account_email: Option<String>,
    pub storage_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAssetItemResult {
    pub asset_id: String,
    pub file_name: String,
    pub success: bool,
    pub provider: String,
    pub remote_id: Option<String>,
    pub remote_url: Option<String>,
    pub remote_location: Option<String>,
    pub backed_up_at: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAssetsResult {
    pub provider: String,
    pub succeeded: Vec<BackupAssetItemResult>,
    pub failed: Vec<BackupAssetItemResult>,
    pub total_requested: usize,
    pub backed_up_count: usize,
    pub failed_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupProgressEvent {
    pub completed: usize,
    pub total: usize,
    pub current_file: String,
    pub provider: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubjectClassificationItem {
    pub asset_id: String,
    pub category: String, // birds | animals | people | landscape
    pub confidence: f64,
    pub source: String, // ml | user
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesClassificationItem {
    pub asset_id: String,
    pub species_name: Option<String>,
    pub species_family: Option<String>,
    pub species_level: Option<String>, // species | family
    pub confidence: Option<f64>,
    pub source: String, // ml | user
    pub geo_region: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityClassificationItem {
    pub asset_id: String,
    pub quality_tier: String, // hi | mid | low
    pub quality_score: f64,
    pub eye_focus_score: Option<f64>,
    pub reason: String,
    pub source: String, // ai | user
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarAssetResult {
    pub asset_id: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchMetadataUpdateRequest {
    pub asset_ids: Vec<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub caption: Option<String>,
    #[serde(default)]
    pub creator: Option<String>,
    #[serde(default)]
    pub copyright: Option<String>,
    #[serde(default)]
    pub add_tags: Vec<String>,
    #[serde(default)]
    pub remove_tags: Vec<String>,
    #[serde(default)]
    pub write_xmp: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenamePreviewItem {
    pub asset_id: String,
    pub old_path: String,
    pub old_name: String,
    pub new_name: String,
    pub new_path: String,
    pub paired_old_path: Option<String>,
    pub paired_new_path: Option<String>,
    pub conflict: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameExecuteResult {
    pub batch_id: String,
    pub renamed_count: usize,
    pub paired_renamed_count: usize,
    pub skipped_count: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeoutRepairResult {
    pub dry_run: bool,
    pub matched_files: usize,
    pub dates_restored: usize,
    pub gps_restored: usize,
    pub descriptions_restored: usize,
    pub xmp_written: usize,
    pub sample_changes: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderResortResult {
    pub dry_run: bool,
    pub total_files: usize,
    pub planned_or_moved: usize,
    pub skipped_existing: usize,
    pub target_root: String,
    pub sample_moves: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveMergeResult {
    pub dry_run: bool,
    pub scanned_files: usize,
    pub unique_to_copy: usize,
    pub duplicates_skipped: usize,
    pub bytes_saved_dedup: i64,
    pub copied_count: usize,
    pub target_dir: String,
    pub sample_actions: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveHealthIssue {
    pub asset_id: String,
    pub file_name: String,
    pub file_path: String,
    pub status: String, // missing | corrupted
    pub checked_at: String,
    pub details: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveHealthSummary {
    pub total_assets: usize,
    pub verified_count: usize,
    pub missing_count: usize,
    pub corrupted_count: usize,
    pub unbacked_up_count: usize,
    pub missing_exif_date_count: usize,
    pub last_checked_at: Option<String>,
    pub issues: Vec<ArchiveHealthIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveHealthProgressEvent {
    pub checked: usize,
    pub total: usize,
    pub verified: usize,
    pub corrupted: usize,
    pub missing: usize,
    pub current_file: String,
    pub done: bool,
}
