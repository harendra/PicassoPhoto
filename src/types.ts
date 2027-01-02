export type ThemeMode = "neutral" | "oled" | "light";
export type ViewMode =
  | "chronological"
  | "folders"
  | "map"
  | "subjects"
  | "people"
  | "albums"
  | "stats"
  | "duplicates"
  | "trash"
  | "copying"
  | "settings";
export type CloudBackupProvider = "google_drive" | "google_photos";
export type GoogleDriveMode = "oauth_api" | "desktop_folder";
export type GridLayout = "justified" | "square";
export type QualityTier = "hi" | "mid" | "low" | "unrated";
export type SubjectCategory = "birds" | "animals" | "people" | "landscape";
export type ColorLabel = "red" | "yellow" | "green" | "blue";
export type DominantColorSwatch =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "teal"
  | "blue"
  | "purple"
  | "pink"
  | "brown"
  | "monochrome";
export type WatermarkPosition =
  | "top_left"
  | "top_center"
  | "top_right"
  | "middle_left"
  | "center"
  | "middle_right"
  | "bottom_left"
  | "bottom_center"
  | "bottom_right"
  | "tiled";
export type CullingFlag = "none" | "pick" | "reject";
export type ScrollWheelMode = "navigate" | "zoom";

export interface LibraryFolder {
  id: string;
  rootPath: string;
  name: string;
  isRecursive: boolean;
  watchEnabled: boolean;
  excludeFromDuplicateAlerts: boolean;
  lastScannedAt?: string;
  status: "active" | "offline" | "scanning";
  assetCount: number;
  coverAssetId?: string;
}

export interface AssetEdit {
  rotateDeg: number;
  flipH: boolean;
  flipV: boolean;
  straightenDeg: number;
  cropX?: number;
  cropY?: number;
  cropW?: number;
  cropH?: number;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  temperature: number;
  autoTone: boolean;
}

export interface AssetExif {
  cameraMake?: string;
  cameraModel?: string;
  lensModel?: string;
  focalLengthMm?: number;
  apertureF?: number;
  shutterSpeed?: string;
  iso?: number;
  gpsLat?: number;
  gpsLon?: number;
  colorSpace?: string;
  iccProfileName?: string;
}

export interface Asset {
  id: string;
  folderId: string;
  stackId?: string;
  pairedRawPath?: string;
  burstGroupId?: string;
  burstCount?: number;
  derivedFromAssetId?: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  mediaType: "raw" | "jpeg" | "image" | "video";
  isEmbeddedJpegFallback: boolean;
  durationMs?: number;
  fileSizeBytes: number;
  sha256Hash: string;
  perceptualHash?: string;
  qualityTier: QualityTier;
  qualitySource: "ai" | "local" | "user";
  qualityScore?: number | null;
  eyeFocusScore?: number | null;
  qualityReason?: string | null;
  qualityScanned?: boolean;
  width: number;
  height: number;
  orientation: number;
  capturedAt?: string;
  fileCreatedAt?: string;
  fileModifiedAt?: string;
  effectiveDate: string;
  effectiveDateOverride?: string;
  effectiveDateSource: "exif" | "created" | "modified" | "user_shift";
  locationLat?: number;
  locationLon?: number;
  locationSource?: "exif" | "user";
  locationPlaceName?: string;
  isFavorite: boolean;
  rating: number;
  flag: CullingFlag;
  colorLabel?: string;
  isTrashed: boolean;
  trashedFromPath?: string;
  trashedAt?: string;
  duplicateCount: number;
  backupStatus?: "disk" | "cloud" | "pending";
  backupProvider?: CloudBackupProvider | null;
  backedUpAt?: string | null;
  backupRemoteUrl?: string | null;
  subjectCategory?: SubjectCategory | null;
  subjectConfidence?: number | null;
  subjectSource?: "ml" | "user" | null;
  faceScanned?: boolean;
  speciesName?: string | null;
  speciesFamily?: string | null;
  speciesLevel?: "species" | "family" | null;
  speciesConfidence?: number | null;
  speciesSource?: "ml" | "user" | null;
  speciesGeoRegion?: string | null;
  speciesScanned?: boolean;
  exif?: AssetExif;
  edit?: AssetEdit;
  aiSubject?: string;
  aiCaption?: string;
  aiKeywords: string[];
  aiFocusReason?: string;
  peopleNames: string[];
  dominantColor?: DominantColorSwatch | string | null;
  isScreenshot?: boolean;
  title?: string | null;
  creator?: string | null;
  copyright?: string | null;
  ocrText?: string | null;
  tags?: string[];
  /** Browser-preview data URL (unused in native Tauri mode where media:// is used) */
  previewUrl?: string;
}

export interface SmartAlbumRules {
  subject?: SubjectCategory | "any";
  species?: string;
  minRating?: number;
  favoriteOnly?: boolean;
  flag?: CullingFlag | "any";
  colorLabel?: ColorLabel | "any";
  qualityTier?: QualityTier | "any";
  mediaType?: "all" | "raw" | "processed" | "video";
  year?: string;
  cameraContains?: string;
  tagPrefix?: string;
  personName?: string;
  dominantColor?: DominantColorSwatch | "any";
  unbackedUpOnly?: boolean;
  excludeScreenshots?: boolean;
  query?: string;
}

export interface Album {
  id: string;
  name: string;
  description?: string;
  isSmart: boolean;
  smartRule?: string;
  smartRules?: SmartAlbumRules;
  assetIds: string[];
}

export interface PersonCluster {
  id: string;
  name: string;
  isNamed?: boolean;
  assetCount?: number;
  coverAssetId?: string | null;
  avatarDataUrl?: string | null;
  bestSharpness?: number;
  assetIds: string[];
  isHidden?: boolean;
}

export interface FaceBbox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetectedFaceInput {
  bbox: FaceBbox;
  descriptor: number[];
  sharpness: number;
  confidence: number;
  faceCropDataUrl: string;
}

export type FaceDetectionPhase =
  | "idle"
  | "loading"
  | "running"
  | "paused"
  | "completed"
  | "error";

export interface FaceDetectionProgress {
  phase: FaceDetectionPhase;
  mode: "passive" | "manual";
  backend: string | null;
  totalPeoplePhotos: number;
  scannedPeoplePhotos: number;
  detectedFacesCount: number;
  peopleCount: number;
  currentFile: string;
  pausedReason?: string | null;
  error?: string | null;
}

export interface ExternalProgram {
  id: string;
  name: string;
  executablePath: string;
  shortcutKey?: string;
  isDefault: boolean;
  stackFilePreference: "raw" | "jpeg" | "prompt";
}

export interface BackupTarget {
  id: string;
  name: string;
  targetType: "local_disk" | "nas" | "s3" | "gcs" | "gdrive" | "onedrive" | "dropbox";
  destinationUri: string;
  encryptionEnabled: boolean;
  preserveStructure: boolean;
  lastBackupAt?: string;
}

export interface AIProviderConfig {
  id: string;
  providerType: "gemini" | "openai" | "claude";
  displayName: string;
  modelName: string;
  isDefault: boolean;
  writeXmpSidecar: boolean;
  hasKey: boolean;
}

export interface ImportRequest {
  sourceDrive: string;
  targetRootPath: string;
  folderStructure: "YYYY/MM/DD" | "album/YYYYMMDD" | "album/YYYY/MM/DD";
  albumName?: string;
  mediaTypes: string[];
  skipDuplicates: boolean;
  addToLibrary?: boolean;
  fallbackLat?: number;
  fallbackLon?: number;
  fallbackPlaceName?: string;
}

export interface DetectedCameraCard {
  path: string;
  label: string;
  driveRoot: string;
}

export interface ImportSourcePreview {
  sourcePath: string;
  totalPhotos: number;
  rawCount: number;
  jpegCount: number;
  totalVideos: number;
  totalFiles: number;
  totalBytes: number;
  newPhotos: number;
  newVideos: number;
  newFiles: number;
  newBytes: number;
  duplicateCount: number;
  duplicateBytes: number;
}

export interface ImportDestinationCheck {
  isInLibrary: boolean;
  coveringFolderName?: string | null;
  albumExists: boolean;
  existingAlbumPath?: string | null;
}

export interface ImportProgressEvent {
  jobId: string;
  sourceDrive: string;
  targetRootPath: string;
  albumName?: string | null;
  addToLibrary: boolean;
  phase: "scanning" | "copying" | "indexing" | "done" | "cancelled";
  totalFiles: number;
  processedFiles: number;
  remainingFiles: number;
  copiedCount: number;
  skippedDuplicates: number;
  geotaggedCount: number;
  errorCount: number;
  totalBytes: number;
  copiedBytes: number;
  bytesPerSec: number;
  etaSeconds?: number | null;
  elapsedSeconds: number;
  currentFile: string;
  currentDestPath: string;
  currentMediaType: string;
  recentFiles: string[];
  errors: string[];
  startedAt: string;
  done: boolean;
  cancelled: boolean;
}

export interface ExportResizeRequest {
  assetIds: string[];
  destinationDir: string;
  newSubfolderName?: string;
  maxLongestEdge?: number;
  maxWidth?: number;
  maxHeight?: number;
  scalePercent?: number;
  resamplingMethod?: "lanczos3" | "catmull_rom" | "mitchell" | "area";
  outputSharpening?: boolean;
  format: "jpeg" | "webp" | "png" | "tiff";
  quality: number;
  targetMaxKb?: number;
  watermarkText?: string;
  watermarkImagePath?: string;
  watermarkPosition?: WatermarkPosition;
  watermarkOpacity?: number;
  filenameSuffix?: string;
  conflictPolicy?: "rename" | "skip" | "overwrite";
  preventUpscale: boolean;
  preserveExif: boolean;
  stripGpsOnly: boolean;
  suppressDuplicateAlerts: boolean;
}

export interface TrashPreview {
  assetIds: string[];
  totalFiles: number;
  totalBytes: number;
  destinationKind: string;
  sampleNames: string[];
  qualityBreakdown: Record<string, number>;
}

export interface SavedExternalProgram {
  name: string;
  path: string;
}

export interface UserSettings {
  theme?: ThemeMode;
  scrollWheelMode?: ScrollWheelMode;
  gridLayout?: GridLayout;
  thumbSize?: number;
  cacheLimitGb?: number;
  groupBursts?: boolean;
  onboardingCompleted?: boolean;
  pendingAddFolder?: string | null;
  pendingOpenFile?: string | null;
  externalPrograms?: SavedExternalProgram[];
  lastImportDestDir?: string | null;
  autoAdvanceCulling?: boolean;
}

export interface OpenMediaFileResult {
  asset: Asset;
  folder: LibraryFolder;
  addedFolderToLibrary: boolean;
  addedPhotoToIndex: boolean;
}

export interface StorageConfigInfo {
  activeDataDir: string;
  defaultDataDir: string;
  configuredDataDir?: string | null;
  isCustom: boolean;
  isPortable: boolean;
  restartRequired: boolean;
  catalogDbPath: string;
  thumbsDbPath: string;
  settingsFilePath: string;
  cacheDirPath: string;
  trashDirPath: string;
  catalogBytes: number;
  thumbsBytes: number;
  cacheBytes: number;
}

export interface SetDataDirResult {
  config: StorageConfigInfo;
  migratedFiles: number;
  restartRequired: boolean;
}

export interface CloudBackupConfig {
  activeProvider: CloudBackupProvider | null;
  googleClientId: string;
  hasClientSecret: boolean;
  usingBundledOAuth: boolean;
  driveMode: GoogleDriveMode;
  driveConnected: boolean;
  driveAccountEmail?: string | null;
  driveFolderName: string;
  driveFolderId?: string | null;
  driveLocalSyncDir?: string | null;
  driveOrganizeByDate: boolean;
  photosConnected: boolean;
  photosAccountEmail?: string | null;
  photosAlbumName: string;
  photosAlbumId?: string | null;
}

export interface CloudBackupConfigUpdate {
  activeProvider?: string | null;
  googleClientId?: string;
  googleClientSecret?: string;
  driveMode?: GoogleDriveMode;
  driveFolderName?: string;
  driveLocalSyncDir?: string;
  driveOrganizeByDate?: boolean;
  photosAlbumName?: string;
}

export interface BackupTestResult {
  ok: boolean;
  provider: CloudBackupProvider;
  message: string;
  accountEmail?: string | null;
  storageSummary?: string | null;
}

export interface BackupAssetItemResult {
  assetId: string;
  fileName: string;
  success: boolean;
  provider: CloudBackupProvider;
  remoteId?: string | null;
  remoteUrl?: string | null;
  remoteLocation?: string | null;
  backedUpAt?: string | null;
  error?: string | null;
}

export interface BackupAssetsResult {
  provider: CloudBackupProvider;
  succeeded: BackupAssetItemResult[];
  failed: BackupAssetItemResult[];
  totalRequested: number;
  backedUpCount: number;
  failedCount: number;
}

export interface BackupProgressEvent {
  completed: number;
  total: number;
  currentFile: string;
  provider: CloudBackupProvider;
  done: boolean;
}

export interface DriveStorageInfo {
  id: string;
  label: string;
  mountPath: string;
  totalBytes: number;
  availableBytes: number;
  usedBytes: number;
  isLibraryDrive: boolean;
  isRemovable: boolean;
  libraryFolderNames: string[];
}

export interface SystemStorageInfo {
  totalBytes: number;
  availableBytes: number;
  usedBytes: number;
  libraryDrivesTotalBytes: number;
  libraryDrivesAvailableBytes: number;
  drives: DriveStorageInfo[];
}

export interface SubjectClassificationItem {
  assetId: string;
  category: SubjectCategory;
  confidence: number;
  source: "ml" | "user";
}

export type SubjectDetectionPhase =
  | "idle"
  | "downloading"
  | "loading"
  | "running"
  | "paused"
  | "completed"
  | "error";

export interface SubjectDetectionProgress {
  phase: SubjectDetectionPhase;
  mode: "passive" | "manual";
  backend: "webgpu" | "wasm" | null;
  modelId: string;
  downloadPercent: number;
  downloadFile: string;
  totalImages: number;
  classifiedImages: number;
  totalBursts: number;
  processedBursts: number;
  burstSavingsCount: number;
  currentFile: string;
  currentCategory: SubjectCategory | null;
  pausedReason?: string | null;
  error?: string | null;
  startedAt?: number | null;
  completedAt?: number | null;
}

export type SpeciesLevel = "species" | "family";

export interface SpeciesClassificationItem {
  assetId: string;
  speciesName: string | null;
  speciesFamily: string | null;
  speciesLevel: SpeciesLevel | null;
  confidence: number | null;
  source: "ml" | "user";
  geoRegion: string | null;
}

export type SpeciesDetectionPhase =
  | "idle"
  | "downloading"
  | "loading"
  | "running"
  | "paused"
  | "completed"
  | "error";

export interface SpeciesDetectionProgress {
  phase: SpeciesDetectionPhase;
  mode: "passive" | "manual";
  backend: "webgpu" | "wasm" | null;
  downloadPercent: number;
  totalWildlifePhotos: number;
  scannedWildlifePhotos: number;
  taggedWildlifePhotos: number;
  totalBursts: number;
  processedBursts: number;
  currentFile: string;
  currentLabel: string | null;
  currentLevel: SpeciesLevel | null;
  currentGeoUsed: string | null;
  pausedReason?: string | null;
  error?: string | null;
}

export interface QualityClassificationItem {
  assetId: string;
  qualityTier: "hi" | "mid" | "low";
  qualityScore: number;
  eyeFocusScore: number | null;
  reason: string;
  source: "ai" | "user";
}

export type QualityDetectionPhase =
  | "idle"
  | "downloading"
  | "loading"
  | "running"
  | "paused"
  | "completed"
  | "error";

export interface QualityDetectionProgress {
  phase: QualityDetectionPhase;
  mode: "passive" | "manual";
  backend: "webgpu" | "wasm" | null;
  downloadPercent: number;
  totalPhotos: number;
  scannedPhotos: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  currentFile: string;
  currentTier: "hi" | "mid" | "low" | null;
  pausedReason?: string | null;
  error?: string | null;
}

export interface SimilarAssetResult {
  assetId: string;
  score: number;
}

export interface BatchMetadataUpdateRequest {
  assetIds: string[];
  title?: string;
  caption?: string;
  creator?: string;
  copyright?: string;
  addTags?: string[];
  removeTags?: string[];
  writeXmp?: boolean;
}

export interface BatchRenamePreviewItem {
  assetId: string;
  oldPath: string;
  oldName: string;
  newName: string;
  newPath: string;
  pairedOldPath?: string | null;
  pairedNewPath?: string | null;
  conflict: boolean;
  reason?: string | null;
}

export interface BatchRenameExecuteResult {
  batchId: string;
  renamedCount: number;
  pairedRenamedCount: number;
  skippedCount: number;
  errors: string[];
}

export interface TakeoutRepairResult {
  dryRun: boolean;
  matchedFiles: number;
  datesRestored: number;
  gpsRestored: number;
  descriptionsRestored: number;
  xmpWritten: number;
  sampleChanges: string[];
  errors: string[];
}

export interface FolderResortResult {
  dryRun: boolean;
  totalFiles: number;
  plannedOrMoved: number;
  skippedExisting: number;
  targetRoot: string;
  sampleMoves: string[];
  errors: string[];
}

export interface DriveMergeResult {
  dryRun: boolean;
  scannedFiles: number;
  uniqueToCopy: number;
  duplicatesSkipped: number;
  bytesSavedDedup: number;
  copiedCount: number;
  targetDir: string;
  sampleActions: string[];
  errors: string[];
}

export interface ArchiveHealthIssue {
  assetId: string;
  fileName: string;
  filePath: string;
  status: "missing" | "corrupted" | string;
  checkedAt: string;
  details?: string | null;
}

export interface ArchiveHealthSummary {
  totalAssets: number;
  verifiedCount: number;
  missingCount: number;
  corruptedCount: number;
  unbackedUpCount: number;
  missingExifDateCount: number;
  lastCheckedAt?: string | null;
  issues: ArchiveHealthIssue[];
}

export interface ArchiveHealthProgressEvent {
  checked: number;
  total: number;
  verified: number;
  corrupted: number;
  missing: number;
  currentFile: string;
  done: boolean;
}
