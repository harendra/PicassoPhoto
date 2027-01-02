import {
  ArchiveHealthProgressEvent,
  ArchiveHealthSummary,
  Asset,
  AssetEdit,
  BackupAssetsResult,
  BackupProgressEvent,
  BackupTestResult,
  BatchMetadataUpdateRequest,
  BatchRenameExecuteResult,
  BatchRenamePreviewItem,
  CloudBackupConfig,
  CloudBackupConfigUpdate,
  CloudBackupProvider,
  DetectedCameraCard,
  DetectedFaceInput,
  DriveMergeResult,
  ExportResizeRequest,
  FolderResortResult,
  ImportDestinationCheck,
  ImportProgressEvent,
  ImportRequest,
  ImportSourcePreview,
  LibraryFolder,
  OpenMediaFileResult,
  PersonCluster,
  QualityClassificationItem,
  SetDataDirResult,
  SimilarAssetResult,
  SpeciesClassificationItem,
  StorageConfigInfo,
  SubjectClassificationItem,
  SystemStorageInfo,
  TakeoutRepairResult,
  ThemeMode,
  TrashPreview,
  UserSettings,
} from "../types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isWindowsWebView(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

/** Resolve zero-copy local media URL (http://media.localhost on Windows WebView2, media://localhost on macOS/Linux). */
export function getAssetMediaUrlById(
  assetId: string,
  variant: "thumb" | "preview" | "actual_raw" | "original" = "thumb"
): string {
  const encoded = encodeURIComponent(assetId);
  const query = variant === "preview" ? "variant=preview&hq=3" : `variant=${variant}`;
  if (isWindowsWebView()) {
    return `http://media.localhost/asset/${encoded}?${query}`;
  }
  return `media://localhost/asset/${encoded}?${query}`;
}

/** Resolve the zero-copy media URL in native Tauri mode, or SVG preview in browser mode. */
export function getAssetMediaUrl(
  asset: Asset,
  variant: "thumb" | "preview" | "actual_raw" | "original" = "thumb"
): string {
  if (isTauriRuntime()) {
    return getAssetMediaUrlById(asset.id, variant);
  }
  return asset.previewUrl || "";
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function pickNativeFolder(title = "Select Photo Folder"): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({ directory: true, multiple: false, title });
    return typeof selected === "string" ? selected : null;
  }
  return window.prompt(title, "D:\\Photos\\NewFolder");
}

export async function pickNativeMediaFile(title = "Open Photo (JPEG / RAW)"): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: false,
      multiple: false,
      title,
      filters: [
        {
          name: "Photos & RAW Images",
          extensions: [
            "jpg", "jpeg",
            "nef", "nrw", "cr2", "cr3", "arw", "sr2", "srf", "dng", "raf", "orf", "rw2", "pef", "rwl", "3fr", "srw", "iiq", "kdc", "mrw", "x3f",
            "png", "webp", "heic", "heif", "tif", "tiff", "bmp", "avif",
          ],
        },
        { name: "JPEG Images", extensions: ["jpg", "jpeg"] },
        {
          name: "RAW Camera Files",
          extensions: [
            "nef", "nrw", "cr2", "cr3", "arw", "sr2", "srf", "dng", "raf", "orf", "rw2", "pef", "rwl", "3fr", "srw", "iiq", "kdc", "mrw", "x3f",
          ],
        },
        { name: "Videos", extensions: ["mp4", "mov", "mts", "m2ts", "mkv", "avi", "webm", "m4v"] },
      ],
    });
    return typeof selected === "string" ? selected : null;
  }
  return window.prompt(title, "D:\\Photos\\Sample\\IMG_0001.JPG");
}

export async function pickNativeSaveFile(defaultName: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    return save({ defaultPath: defaultName });
  }
  return window.prompt("Backup destination file path:", `C:\\Backups\\${defaultName}`);
}

export async function pickNativeProgramFile(title = "Choose Program"): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: false,
      multiple: false,
      title,
      ...(isWindowsWebView()
        ? {
            filters: [
              { name: "Programs", extensions: ["exe", "bat", "cmd", "lnk"] },
              { name: "All Files", extensions: ["*"] },
            ],
          }
        : {}),
    });
    return typeof selected === "string" ? selected : null;
  }
  return window.prompt(title, "C:\\Program Files\\GIMP 2\\bin\\gimp-2.10.exe");
}

export async function pickNativeJsonFile(title = "Select Google OAuth Credentials JSON"): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: false,
      multiple: false,
      title,
      filters: [{ name: "JSON Credentials", extensions: ["json"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  return window.prompt(title, "client_secret.json");
}

export function deriveProgramName(programPath: string): string {
  const cleaned = programPath.trim().replace(/[\\/]+$/, "");
  const leaf = cleaned.split(/[\\/]/).pop() || cleaned;
  const withoutExt = leaf.replace(/\.(exe|app|lnk|bat|cmd)$/i, "").trim();
  return withoutExt || "External Program";
}

export interface ScanProgressEvent {
  folderId: string;
  folderName: string;
  scannedCount: number;
  totalDiscovered: number;
  currentFile: string;
  lastAssetId?: string | null;
  done: boolean;
  cancelled?: boolean;
}

export async function subscribeFsDeltas(onDelta: () => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen("library://fs-delta", () => {
    onDelta();
  });
  return unlisten;
}

export async function subscribeScanProgress(
  onProgress: (evt: ScanProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<ScanProgressEvent>("library://scan-progress", (e) => {
    onProgress(e.payload);
  });
  return unlisten;
}

export async function subscribeImportProgress(
  onProgress: (evt: ImportProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<ImportProgressEvent>("library://import-progress", (e) => {
    onProgress(e.payload);
  });
  return unlisten;
}

// O(1) per-assetId pub/sub for live thumbnail backfill notifications (avoids full App re-renders)
const thumbReadyListeners = new Map<string, Set<() => void>>();

export function notifyThumbsReady(assetIds: string[]): void {
  for (const id of assetIds) {
    const set = thumbReadyListeners.get(id);
    if (set) {
      set.forEach((cb) => cb());
    }
  }
}

export function onThumbReady(assetId: string, cb: () => void): () => void {
  let set = thumbReadyListeners.get(assetId);
  if (!set) {
    set = new Set();
    thumbReadyListeners.set(assetId, set);
  }
  set.add(cb);
  return () => {
    const cur = thumbReadyListeners.get(assetId);
    if (cur) {
      cur.delete(cb);
      if (cur.size === 0) thumbReadyListeners.delete(assetId);
    }
  };
}

export interface ExportProgressEvent {
  completed: number;
  total: number;
  currentFile: string;
  done: boolean;
}

export async function subscribeExportProgress(
  onProgress: (evt: ExportProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<ExportProgressEvent>("library://export-progress", (e) => {
    onProgress(e.payload);
  });
  return unlisten;
}

export async function subscribeBackupProgress(
  onProgress: (evt: BackupProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<BackupProgressEvent>("library://backup-progress", (e) => {
    onProgress(e.payload);
  });
  return unlisten;
}

export async function pickNativeImageLogo(title = "Select PNG Watermark Logo"): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: false,
      multiple: false,
      title,
      filters: [{ name: "Watermark Logo (PNG / WebP)", extensions: ["png", "webp"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  return window.prompt(title, "logo.png");
}

export async function subscribeHealthProgress(
  onProgress: (evt: ArchiveHealthProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<ArchiveHealthProgressEvent>("health://progress", (e) => {
    onProgress(e.payload);
  });
  return unlisten;
}

export async function subscribeThumbsUpdated(
  onUpdated: (assetIds: string[]) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<string[]>("library://thumbs-updated", (e) => {
    if (Array.isArray(e.payload) && e.payload.length > 0) {
      notifyThumbsReady(e.payload);
      onUpdated(e.payload);
    }
  });
  return unlisten;
}

export const desktopApi = {
  async listFolders(): Promise<LibraryFolder[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<LibraryFolder[]>("folders_list");
  },

  async addFolder(rootPath: string, isRecursive = true, watchEnabled = true): Promise<LibraryFolder | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<LibraryFolder>("folders_add", {
      rootPath,
      isRecursive,
      watchEnabled,
      excludeFromDuplicateAlerts: false,
    });
  },

  async removeFolder(folderId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("folders_remove", { folderId });
  },

  async rescanFolder(folderId: string): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>("folders_rescan", { folderId });
  },

  async cancelScan(folderId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("folders_cancel_scan", { folderId });
  },

  async queryAssets(
    includeTrashed = false,
    limit?: number,
    offset = 0
  ): Promise<Asset[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<Asset[]>("assets_query", {
      params: {
        includeTrashed,
        dateGroupOrder: "desc",
        intraDayOrder: "asc",
        limit: limit ?? null,
        offset,
      },
    });
  },

  /**
   * Progressively stream ALL assets in 10,000-row pages so 64,000–250,000+ libraries never truncate
   * at 10,000 items (only showing the latest year), while painting the first page in <200ms!
   */
  async queryAllAssets(
    includeTrashed = false,
    options?: {
      pageSize?: number;
      maxPages?: number;
      shouldCancel?: () => boolean;
      onPage?: (accumulated: Asset[], done: boolean) => void;
    }
  ): Promise<Asset[] | null> {
    if (!isTauriRuntime()) return null;
    const pageSize = options?.pageSize ?? 10000;
    const maxPages = options?.maxPages ?? Number.POSITIVE_INFINITY;
    const all: Asset[] = [];
    let offset = 0;
    let pageNum = 0;

    while (pageNum < maxPages) {
      if (options?.shouldCancel?.()) return null;
      const page = await tauriInvoke<Asset[]>("assets_query", {
        params: {
          includeTrashed,
          dateGroupOrder: "desc",
          intraDayOrder: "asc",
          limit: pageSize,
          offset,
        },
      });
      if (options?.shouldCancel?.()) return null;
      if (!page || page.length === 0) {
        if (pageNum === 0) {
          options?.onPage?.([], true);
        } else {
          options?.onPage?.(all, true);
        }
        break;
      }
      for (let i = 0; i < page.length; i++) {
        all.push(page[i]);
      }
      pageNum++;
      const isLast = page.length < pageSize || pageNum >= maxPages;
      options?.onPage?.(all.slice(), isLast);
      if (isLast) break;
      offset += page.length;
    }

    return all;
  },

  async runImport(req: ImportRequest): Promise<{ importedCount: number; skippedDuplicates: number; geotaggedCount: number } | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke("imports_run", { req });
  },

  async detectCameraCards(): Promise<DetectedCameraCard[]> {
    if (!isTauriRuntime()) return [];
    return tauriInvoke<DetectedCameraCard[]>("imports_detect_camera_cards");
  },

  async previewImportSource(
    sourceDrive: string,
    skipDuplicates: boolean,
    targetRootPath?: string,
    folderStructure?: string,
    albumName?: string
  ): Promise<ImportSourcePreview | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<ImportSourcePreview>("imports_preview_source", {
      sourceDrive,
      skipDuplicates,
      targetRootPath: targetRootPath?.trim() || null,
      folderStructure: folderStructure || null,
      albumName: albumName?.trim() || null,
    });
  },

  async checkImportDestination(
    targetRootPath: string,
    albumName?: string
  ): Promise<ImportDestinationCheck | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<ImportDestinationCheck>("imports_check_destination", {
      targetRootPath,
      albumName: albumName || null,
    });
  },

  async startImport(req: ImportRequest): Promise<ImportProgressEvent | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<ImportProgressEvent>("imports_start", { req });
  },

  async cancelImport(jobId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("imports_cancel", { jobId });
  },

  async getImportStatus(): Promise<ImportProgressEvent | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<ImportProgressEvent | null>("imports_get_status");
  },

  async exportResize(
    req: ExportResizeRequest
  ): Promise<{ exportedCount: number; destinationDir: string; outputFiles: string[]; errors: string[] } | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke("assets_export_resize", { req });
  },

  async openFolderInExplorer(folderPath: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("folder_open_in_explorer", { folderPath });
  },

  async batchUpdate(payload: {
    assetIds: string[];
    isFavorite?: boolean;
    rating?: number;
    flag?: string;
    colorLabel?: string;
    qualityTier?: string;
    locationLat?: number;
    locationLon?: number;
    locationPlaceName?: string;
    clearLocation?: boolean;
  }): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("assets_batch_update", payload);
  },

  async saveEdit(assetId: string, edit: AssetEdit): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("assets_save_edit", { assetId, edit });
  },

  async shiftDate(assetIds: string[], offsetSeconds: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("assets_shift_date", { assetIds, offsetSeconds });
  },

  async trashPreview(assetIds: string[]): Promise<TrashPreview | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<TrashPreview>("assets_trash_preview", { assetIds });
  },

  async trashExecute(assetIds: string[], confirmedByUser: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("assets_trash_execute", {
      req: { assetIds, includeRawJpegPairs: true, confirmedByUser },
    });
  },

  async trashRestore(assetIds: string[]): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("trash_restore", { assetIds });
  },

  async trashEmpty(confirmedByUser: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("trash_empty", { confirmedByUser });
  },

  async revealInFileManager(assetId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("assets_reveal", { assetId });
  },

  async copyToFolder(assetIds: string[], parentDir: string, newFolderName?: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<string>("assets_copy_to_folder", { assetIds, parentDir, newFolderName });
  },

  async launchExternalProgram(executablePath: string, filePaths: string[]): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("external_program_launch", { executablePath, filePaths });
  },

  async enforceCacheQuota(maxCacheGb: number): Promise<number | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<number>("maintenance_enforce_cache", { maxCacheGb });
  },

  async backupCatalog(destPath: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<string>("maintenance_backup_catalog", { destPath });
  },

  async getStorageConfig(): Promise<StorageConfigInfo | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<StorageConfigInfo>("settings_get_storage_config");
  },

  async setDataDir(newDir: string | null, migrateExisting = true): Promise<SetDataDirResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<SetDataDirResult>("settings_set_data_dir", {
      newDir,
      migrateExisting,
    });
  },

  async loadUserSettings(): Promise<UserSettings | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<UserSettings>("settings_load_user_settings");
  },

  async saveUserSettings(settings: UserSettings): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("settings_save_user_settings", { settings });
  },

  async restartApp(): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("app_restart");
  },

  async takeStartupFile(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<string | null>("app_take_startup_file");
  },

  async openMediaFile(filePath: string): Promise<OpenMediaFileResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<OpenMediaFileResult>("assets_open_file", { filePath });
  },

  async getCloudBackupConfig(): Promise<CloudBackupConfig | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<CloudBackupConfig>("backup_get_config");
  },

  async updateCloudBackupConfig(update: CloudBackupConfigUpdate): Promise<CloudBackupConfig | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<CloudBackupConfig>("backup_update_config", { update });
  },

  async importGoogleOAuthJson(filePath: string): Promise<CloudBackupConfig | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<CloudBackupConfig>("backup_import_google_oauth_json", { filePath });
  },

  async startGoogleOAuth(provider: CloudBackupProvider): Promise<CloudBackupConfig | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<CloudBackupConfig>("backup_start_google_oauth", { provider });
  },

  async cancelGoogleOAuth(): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("backup_cancel_google_oauth");
  },

  async disconnectBackupProvider(provider: CloudBackupProvider): Promise<CloudBackupConfig | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<CloudBackupConfig>("backup_disconnect_provider", { provider });
  },

  async testBackupConnection(provider: CloudBackupProvider): Promise<BackupTestResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<BackupTestResult>("backup_test_connection", { provider });
  },

  async backupAssets(
    assetIds: string[],
    provider?: CloudBackupProvider
  ): Promise<BackupAssetsResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<BackupAssetsResult>("backup_assets", {
      assetIds,
      provider: provider ?? null,
    });
  },

  async openBackupUrl(url: string): Promise<void> {
    if (!isTauriRuntime()) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    await tauriInvoke("backup_open_url", { url });
  },

  async getSystemStorage(): Promise<SystemStorageInfo | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<SystemStorageInfo>("system_storage_get");
  },

  async getSubjectSampleThumb(assetId: string): Promise<ArrayBuffer | null> {
    if (!isTauriRuntime()) return null;
    const raw = await tauriInvoke<ArrayBuffer | Uint8Array | number[]>("subjects_get_thumb_bytes", { assetId });
    if (raw instanceof ArrayBuffer) {
      return raw.byteLength > 0 ? raw : null;
    }
    if (raw instanceof Uint8Array) {
      if (raw.byteLength === 0) return null;
      return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    }
    if (Array.isArray(raw) && raw.length > 0) {
      return new Uint8Array(raw).buffer;
    }
    return null;
  },

  async saveSubjectClassifications(items: SubjectClassificationItem[]): Promise<number> {
    if (!isTauriRuntime() || items.length === 0) return items.length;
    return tauriInvoke<number>("subjects_save_batch", { items });
  },

  async getFaceDetectionImage(assetId: string): Promise<ArrayBuffer | null> {
    if (!isTauriRuntime()) return null;
    const raw = await tauriInvoke<ArrayBuffer | Uint8Array | number[]>("faces_get_image_bytes", { assetId });
    if (raw instanceof ArrayBuffer) {
      return raw.byteLength > 0 ? raw : null;
    }
    if (raw instanceof Uint8Array) {
      if (raw.byteLength === 0) return null;
      return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    }
    if (Array.isArray(raw) && raw.length > 0) {
      return new Uint8Array(raw).buffer;
    }
    return null;
  },

  async listPeople(): Promise<PersonCluster[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<PersonCluster[]>("people_list");
  },

  async saveAssetFaces(assetId: string, faces: DetectedFaceInput[]): Promise<PersonCluster[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<PersonCluster[]>("faces_save_asset_results", { assetId, faces });
  },

  async renamePerson(personId: string, name: string): Promise<PersonCluster[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<PersonCluster[]>("people_rename", { personId, name });
  },

  async mergePeople(sourcePersonId: string, targetPersonId: string): Promise<PersonCluster[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<PersonCluster[]>("people_merge", { sourcePersonId, targetPersonId });
  },

  async resetFaceScans(): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("faces_reset_scans");
  },

  async getSpeciesDetectionImage(assetId: string): Promise<ArrayBuffer | null> {
    if (!isTauriRuntime()) return null;
    const raw = await tauriInvoke<ArrayBuffer | Uint8Array | number[]>("species_get_image_bytes", { assetId });
    if (raw instanceof ArrayBuffer) {
      return raw.byteLength > 0 ? raw : null;
    }
    if (raw instanceof Uint8Array) {
      if (raw.byteLength === 0) return null;
      return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    }
    if (Array.isArray(raw) && raw.length > 0) {
      return new Uint8Array(raw).buffer;
    }
    return null;
  },

  async saveSpeciesClassifications(items: SpeciesClassificationItem[]): Promise<number> {
    if (!isTauriRuntime() || items.length === 0) return items.length;
    return tauriInvoke<number>("species_save_batch", { items });
  },

  async resetSpeciesScans(): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("species_reset_scans");
  },

  async getQualityDetectionImage(assetId: string): Promise<ArrayBuffer | null> {
    if (!isTauriRuntime()) return null;
    const raw = await tauriInvoke<ArrayBuffer | Uint8Array | number[]>("quality_get_image_bytes", { assetId });
    if (raw instanceof ArrayBuffer) {
      return raw.byteLength > 0 ? raw : null;
    }
    if (raw instanceof Uint8Array) {
      if (raw.byteLength === 0) return null;
      return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    }
    if (Array.isArray(raw) && raw.length > 0) {
      return new Uint8Array(raw).buffer;
    }
    return null;
  },

  async saveQualityClassifications(items: QualityClassificationItem[]): Promise<number> {
    if (!isTauriRuntime() || items.length === 0) return items.length;
    return tauriInvoke<number>("quality_save_batch", { items });
  },

  async resetQualityScans(): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke("quality_reset_scans");
  },

  async setWindowTheme(theme: ThemeMode): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await tauriInvoke("window_apply_theme", { theme });
    } catch {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().setTheme(theme === "light" ? "light" : "dark");
      } catch {
        // Ignore OS theme sync errors
      }
    }
  },

  async setPersonHidden(personId: string, hidden: boolean): Promise<PersonCluster[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<PersonCluster[]>("people_set_hidden", { personId, hidden });
  },

  async exportPeopleXmp(assetIds?: string[]): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>("people_export_xmp", { assetIds: assetIds ?? null });
  },

  async findSimilarAssets(assetId: string, limit = 60): Promise<SimilarAssetResult[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<SimilarAssetResult[]>("assets_find_similar", { assetId, limit });
  },

  async backfillVisualIndex(maxItems = 5000): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>("assets_backfill_visual_index", { maxItems });
  },

  async batchUpdateMetadata(req: BatchMetadataUpdateRequest): Promise<number> {
    if (!isTauriRuntime()) return req.assetIds.length;
    return tauriInvoke<number>("assets_batch_update_metadata", {
      req: {
        assetIds: req.assetIds,
        title: req.title ?? null,
        caption: req.caption ?? null,
        creator: req.creator ?? null,
        copyright: req.copyright ?? null,
        addTags: req.addTags ?? [],
        removeTags: req.removeTags ?? [],
        writeXmp: Boolean(req.writeXmp),
      },
    });
  },

  async previewBatchRename(
    assetIds: string[],
    template: string,
    startSeq = 1
  ): Promise<BatchRenamePreviewItem[] | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<BatchRenamePreviewItem[]>("assets_preview_batch_rename", {
      assetIds,
      template,
      startSeq,
    });
  },

  async executeBatchRename(
    assetIds: string[],
    template: string,
    startSeq = 1
  ): Promise<BatchRenameExecuteResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<BatchRenameExecuteResult>("assets_execute_batch_rename", {
      assetIds,
      template,
      startSeq,
    });
  },

  async undoBatchRename(batchId: string): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>("assets_undo_batch_rename", { batchId });
  },

  async repairGoogleTakeout(
    folderPath: string,
    dryRun: boolean,
    writeXmp: boolean
  ): Promise<TakeoutRepairResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<TakeoutRepairResult>("library_takeout_repair", {
      folderPath,
      dryRun,
      writeXmp,
    });
  },

  async resortFolderByDate(
    sourceFolder: string,
    targetRoot: string,
    moveFiles: boolean,
    dryRun: boolean
  ): Promise<FolderResortResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<FolderResortResult>("library_resort_folder", {
      sourceFolder,
      targetRoot,
      moveFiles,
      dryRun,
    });
  },

  async mergeDrives(
    sourceDirs: string[],
    targetDir: string,
    dryRun: boolean
  ): Promise<DriveMergeResult | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<DriveMergeResult>("library_merge_drives", {
      sourceDirs,
      targetDir,
      dryRun,
    });
  },

  async getArchiveHealthSummary(): Promise<ArchiveHealthSummary | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<ArchiveHealthSummary>("archive_health_summary");
  },

  async runArchiveHealthScrub(folderId?: string | null): Promise<ArchiveHealthSummary | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<ArchiveHealthSummary>("archive_health_scrub", {
      folderId: folderId ?? null,
    });
  },

  async restoreAssetFromBackup(assetId: string, backupSourceDir: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return tauriInvoke<string>("archive_restore_from_backup", {
      assetId,
      backupSourceDir,
    });
  },

  async reconcileMissingFiles(): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>("library_reconcile_missing");
  },
};

export function backupProviderLabel(provider?: CloudBackupProvider | string | null): string {
  if (provider === "google_drive") return "Google Drive";
  if (provider === "google_photos") return "Google Photos";
  return "Online Backup";
}

export function formatExifText(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.replace(/\0/g, "").trim();
  if (!trimmed) return "";
  const body = trimmed.replace(/\.\.\.\s*$/, "").trim().replace(/,\s*$/, "").trim();
  if (body.includes('", "') || body.includes('","')) {
    const parts = body
      .replace(/","/g, '", "')
      .split('", "')
      .map((seg) => seg.trim().replace(/^"+|"+$/g, "").trim())
      .filter((seg) => seg.length > 0 && seg !== "...");
    return parts.join(" ");
  }
  return body.replace(/^"+|"+$/g, "").trim();
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatDuration(ms?: number): string {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return "Video";
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatEta(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "Calculating...";
  if (seconds === 0) return "< 1s";
  const total = Math.ceil(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

/** Query OpenStreetMap Nominatim for place name -> coordinates (F16). */
export async function searchOpenStreetMap(query: string): Promise<Array<{ lat: number; lon: number; displayName: string }>> {
  const q = query.trim();
  if (!q) return [];
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(q)}`,
      { headers: { Accept: "application/json" } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>;
    return data.map((d) => ({
      lat: parseFloat(d.lat),
      lon: parseFloat(d.lon),
      displayName: d.display_name,
    }));
  } catch {
    return [];
  }
}
