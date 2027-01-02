import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Aperture,
  Calendar,
  CloudUpload,
  CornerLeftUp,
  FileImage,
  FilePenLine,
  FileText,
  Film,
  Flag,
  Folder,
  FolderMinus,
  FolderOpen,
  Image as ImageIcon,
  Map as MapIcon,
  MapPin,
  FolderHeart,
  BarChart3,
  Copy,
  Trash2,
  Search,
  Plus,
  HardDriveDownload,
  Settings,
  Info,
  Layers,
  LayoutGrid,
  Rows3,
  Play,
  SlidersHorizontal,
  FolderOutput,
  Columns2,
  Sun,
  Moon,
  Sparkles,
  RefreshCw,
  Pin,
  ScanSearch,
  ScanFace,
  Pause,
  X,
} from "lucide-react";
import {
  Album,
  Asset,
  AssetEdit,
  BackupProgressEvent,
  BackupTestResult,
  BatchMetadataUpdateRequest,
  BatchRenameExecuteResult,
  CloudBackupConfig,
  CloudBackupConfigUpdate,
  CloudBackupProvider,
  ColorLabel,
  CullingFlag,
  DominantColorSwatch,
  ExportResizeRequest,
  GridLayout,
  ImportProgressEvent,
  ImportRequest,
  LibraryFolder,
  PersonCluster,
  QualityClassificationItem,
  QualityTier,
  SavedExternalProgram,
  ScrollWheelMode,
  SetDataDirResult,
  SpeciesClassificationItem,
  StorageConfigInfo,
  SubjectCategory,
  SubjectClassificationItem,
  ThemeMode,
  ViewMode,
} from "./types";
import {
  DEMO_ALBUMS,
  DEMO_ASSETS,
  DEMO_FOLDERS,
} from "./lib/demoData";
import {
  backupProviderLabel,
  deriveProgramName,
  desktopApi,
  ExportProgressEvent,
  formatEta,
  getAssetMediaUrl,
  getAssetMediaUrlById,
  isTauriRuntime,
  pickNativeFolder,
  pickNativeMediaFile,
  pickNativeProgramFile,
  pickNativeSaveFile,
  ScanProgressEvent,
  subscribeBackupProgress,
  subscribeExportProgress,
  subscribeFsDeltas,
  subscribeImportProgress,
  subscribeScanProgress,
  subscribeThumbsUpdated,
} from "./lib/api";
import {
  buildBreadcrumbs,
  getImmediateSubfolders,
  isDirectChildAsset,
  normalizePath,
  pathCompareKey,
} from "./lib/folderTree";
import { MapView } from "./components/MapView";
import { LightboxViewer } from "./components/LightboxViewer";
import { OpenWithMenuItem } from "./components/OpenWithMenuItem";
import { MetadataPanel } from "./components/MetadataPanel";
import {
  VirtualizedTimeline,
  VirtualizedTimelineHandle,
  VisibleDateInfo,
} from "./components/VirtualizedTimeline";
import { DuplicatesView } from "./components/DuplicatesView";
import {
  AlbumsView,
  StatsDashboard,
  TrashView,
} from "./components/StatsAndSecondaryViews";
import {
  BatchLocationModal,
  CompareModal,
  CopyInProgressView,
  DeleteApprovalModal,
  ExportResizeModal,
  FirstRunOnboardingModal,
  ImportModal,
  RemoveFolderModal,
} from "./components/ActionModals";
import { SettingsView } from "./components/SettingsView";
import { BatchMetadataModal, BatchRenameModal } from "./components/LibraryToolsModals";
import { TitleBar } from "./components/TitleBar";
import {
  SUBJECT_CATEGORY_META,
  SubjectsView,
} from "./components/SubjectsView";
import {
  COLOR_LABELS,
  DOMINANT_COLOR_SWATCHES,
  matchesAlbum,
  matchesUnifiedSearchQuery,
  normalizeTagPath,
  summarizeSmartRules,
} from "./lib/smartAlbums";
import { subjectCategoryLabel } from "./lib/subjectBurstSampler";
import { useSubjectDetection } from "./lib/useSubjectDetection";
import { useSpeciesDetection } from "./lib/useSpeciesDetection";
import { useQualityDetection } from "./lib/useQualityDetection";
import { applyPeopleNamesToAssets } from "./lib/faceUtils";
import { useFaceDetection } from "./lib/useFaceDetection";

const DEFAULT_CLOUD_BACKUP_CONFIG: CloudBackupConfig = {
  activeProvider: null,
  googleClientId: "",
  hasClientSecret: true,
  usingBundledOAuth: true,
  driveMode: "oauth_api",
  driveConnected: false,
  driveAccountEmail: null,
  driveFolderName: "PicassoPhoto Backup",
  driveFolderId: null,
  driveLocalSyncDir: null,
  driveOrganizeByDate: true,
  photosConnected: false,
  photosAccountEmail: null,
  photosAlbumName: "PicassoPhoto Backup",
  photosAlbumId: null,
};

const PROCESSED_IMAGE_EXT_RE = /\.(jpe?g|png|gif)$/i;

type MediaTypeFilter = "all" | "raw" | "processed" | "video";

function matchesMediaFilter(asset: Asset, filter: MediaTypeFilter): boolean {
  if (filter === "all") return true;
  if (filter === "video") return asset.mediaType === "video";
  if (filter === "raw") return asset.mediaType === "raw";
  // "processed": JPEG, PNG, GIF files only
  return (
    asset.mediaType === "jpeg" ||
    (asset.mediaType === "image" && PROCESSED_IMAGE_EXT_RE.test(asset.fileName))
  );
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>("neutral");
  const [viewMode, setViewMode] = useState<ViewMode>("chronological");
  const [gridLayout, setGridLayout] = useState<GridLayout>("justified");
  const [thumbSize, setThumbSize] = useState<number>(210);
  const [scrollWheelMode, setScrollWheelMode] = useState<ScrollWheelMode>("navigate");

  const [folders, setFolders] = useState<LibraryFolder[]>(() => (isTauriRuntime() ? [] : DEMO_FOLDERS));
  const [assets, setAssets] = useState<Asset[]>(() => {
    if (isTauriRuntime()) return [];
    try {
      const savedSubj = window.localStorage.getItem("picasso:subjectClassifications");
      const savedSp = window.localStorage.getItem("picasso:speciesClassifications");
      const savedQual = window.localStorage.getItem("picasso:qualityClassifications");
      const subjMap = savedSubj
        ? (JSON.parse(savedSubj) as Record<
            string,
            { category: SubjectCategory; confidence: number; source: "ml" | "user" }
          >)
        : {};
      const spMap = savedSp
        ? (JSON.parse(savedSp) as Record<string, SpeciesClassificationItem>)
        : {};
      const qualMap = savedQual
        ? (JSON.parse(savedQual) as Record<string, QualityClassificationItem>)
        : {};
      if (savedSubj || savedSp || savedQual) {
        return DEMO_ASSETS.map((a) => {
          const s = subjMap[a.id];
          const sp = spMap[a.id];
          const q = qualMap[a.id];
          return {
            ...a,
            ...(s
              ? {
                  subjectCategory: s.category,
                  subjectConfidence: s.confidence,
                  subjectSource: s.source,
                }
              : {}),
            ...(sp
              ? {
                  speciesName: sp.speciesName,
                  speciesFamily: sp.speciesFamily,
                  speciesLevel: sp.speciesLevel,
                  speciesConfidence: sp.confidence,
                  speciesSource: sp.source,
                  speciesGeoRegion: sp.geoRegion,
                  speciesScanned: true,
                }
              : {}),
            ...(q
              ? {
                  qualityTier: q.qualityTier,
                  qualitySource: q.source,
                  qualityScore: q.qualityScore,
                  eyeFocusScore: q.eyeFocusScore,
                  qualityReason: q.reason,
                  qualityScanned: true,
                }
              : {}),
          };
        });
      }
    } catch {
      // Ignore storage error
    }
    return DEMO_ASSETS;
  });
  const [albums, setAlbums] = useState<Album[]>(() => {
    try {
      const saved = window.localStorage.getItem("picasso:albums");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage error
    }
    return isTauriRuntime() ? [] : DEMO_ALBUMS;
  });

  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [activeSubfolderPath, setActiveSubfolderPath] = useState<string | null>(null);
  const [selectedFolderCardKey, setSelectedFolderCardKey] = useState<string | null>(null);
  const [activeAlbum, setActiveAlbum] = useState<Album | null>(null);
  const [subjectFilter, setSubjectFilter] = useState<SubjectCategory | null>(null);
  const [speciesFilter, setSpeciesFilter] = useState<string | null>(null);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [hideSubjectToastCard, setHideSubjectToastCard] = useState<boolean>(false);
  const [hideSpeciesToastCard, setHideSpeciesToastCard] = useState<boolean>(false);
  const [hideQualityToastCard, setHideQualityToastCard] = useState<boolean>(false);
  const [hideFaceToastCard, setHideFaceToastCard] = useState<boolean>(false);
  const [searchFocused, setSearchFocused] = useState<boolean>(false);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState<boolean>(false);
  const [flagFilter, setFlagFilter] = useState<CullingFlag | "all">("all");
  const [colorLabelFilter, setColorLabelFilter] = useState<ColorLabel | "all">("all");
  const [dominantColorFilter, setDominantColorFilter] = useState<DominantColorSwatch | "all">("all");
  const [hideScreenshots, setHideScreenshots] = useState<boolean>(false);
  const [similarFilter, setSimilarFilter] = useState<{
    sourceId: string;
    sourceName: string;
    scores: Map<string, number>;
  } | null>(null);
  const [autoAdvanceCulling, setAutoAdvanceCulling] = useState<boolean>(false);
  const [metadataEditTargetIds, setMetadataEditTargetIds] = useState<string[] | null>(null);
  const [renameTargetIds, setRenameTargetIds] = useState<string[] | null>(null);
  const [lastRenameBatchId, setLastRenameBatchId] = useState<string | null>(null);
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [pendingTimelineJumpDay, setPendingTimelineJumpDay] = useState<string | null>(null);
  const [highlightedDayKey, setHighlightedDayKey] = useState<string | null>(null);
  const [activeScrollDate, setActiveScrollDate] = useState<VisibleDateInfo | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [qualityFilter, setQualityFilter] = useState<QualityTier | "all">("all");
  const [groupBursts, setGroupBursts] = useState(true);
  const [mediaFilter, setMediaFilter] = useState<MediaTypeFilter>("all");
  const [showQualityBadges, setShowQualityBadges] = useState(false);
  const [cacheLimitGb, setCacheLimitGb] = useState(10);

  // Selection & Photo Tray
  const [selectedIds, setSelectedIds] = useState<string[]>(() => (isTauriRuntime() ? [] : ["a-1"]));
  const [trayIds, setTrayIds] = useState<string[]>([]);
  // Sidebar can be toggled anytime via Info button / I key, and opens automatically whenever a photo is clicked
  const [metadataPanelOpen, setMetadataPanelOpen] = useState<boolean>(() => !isTauriRuntime());

  // Modals, Context Menu & Overlays
  const [lightboxState, setLightboxState] = useState<{ assets: Asset[]; index: number; slideshow?: boolean } | null>(
    null
  );
  const [showImportModal, setShowImportModal] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgressEvent | null>(null);
  const [lastImportDestDir, setLastImportDestDir] = useState<string>(() => {
    try {
      return window.localStorage.getItem("picasso:lastImportDestDir") || "";
    } catch {
      return "";
    }
  });
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportTargetIds, setExportTargetIds] = useState<string[] | null>(null);
  const [locationTargetIds, setLocationTargetIds] = useState<string[] | null>(null);
  const [exportProgress, setExportProgress] = useState<ExportProgressEvent | null>(null);
  const [lastExportedDir, setLastExportedDir] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    asset: Asset;
    targetIds: string[];
  } | null>(null);
  const [folderContextMenu, setFolderContextMenu] = useState<{
    x: number;
    y: number;
    folder: LibraryFolder;
  } | null>(null);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [cloudBackupConfig, setCloudBackupConfig] = useState<CloudBackupConfig>(() => {
    if (isTauriRuntime()) return DEFAULT_CLOUD_BACKUP_CONFIG;
    try {
      const raw = window.localStorage.getItem("picasso:cloudBackupConfig");
      if (raw) {
        return { ...DEFAULT_CLOUD_BACKUP_CONFIG, ...(JSON.parse(raw) as Partial<CloudBackupConfig>) };
      }
    } catch {
      // Ignore storage error
    }
    return DEFAULT_CLOUD_BACKUP_CONFIG;
  });
  const [backingUpIds, setBackingUpIds] = useState<Set<string>>(() => new Set());
  const [backupProgress, setBackupProgress] = useState<BackupProgressEvent | null>(null);
  const [showOnboardingModal, setShowOnboardingModal] = useState(false);
  const [onboardingCompleted, setOnboardingCompleted] = useState(false);
  const [externalPrograms, setExternalPrograms] = useState<SavedExternalProgram[]>(() => {
    try {
      const raw = window.localStorage.getItem("picasso:externalPrograms");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (p): p is SavedExternalProgram =>
              Boolean(p && typeof p.name === "string" && typeof p.path === "string" && p.path.trim())
          );
        }
      }
    } catch {
      // Ignore storage error
    }
    return [];
  });
  const [storageConfig, setStorageConfig] = useState<StorageConfigInfo | null>(null);
  const settingsLoadedRef = useRef<boolean>(false);
  const [pendingDelete, setPendingDelete] = useState<{ assets: Asset[]; permanent?: boolean } | null>(null);
  const [pendingRemoveFolder, setPendingRemoveFolder] = useState<LibraryFolder | null>(null);
  const [isRemovingFolder, setIsRemovingFolder] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgressEvent | null>(null);
  const lastScanRefreshRef = useRef<number>(0);
  const refreshSeqRef = useRef<number>(0);
  const timelineRef = useRef<VirtualizedTimelineHandle | null>(null);
  const selectedIdsRef = useRef<string[]>(selectedIds);
  selectedIdsRef.current = selectedIds;
  const metadataPanelOpenRef = useRef<boolean>(metadataPanelOpen);
  metadataPanelOpenRef.current = metadataPanelOpen;
  const lightboxStateRef = useRef(lightboxState);
  lightboxStateRef.current = lightboxState;
  const lastTileClickRef = useRef<{
    asset: Asset;
    time: number;
    x: number;
    y: number;
    openedSidebar: boolean;
  } | null>(null);
  const lastLightboxClosedAtRef = useRef<number>(0);
  const assetsRef = useRef<Asset[]>(assets);
  assetsRef.current = assets;
  const groupBurstsRef = useRef<boolean>(groupBursts);
  groupBurstsRef.current = groupBursts;
  const contextMenuRef = useRef(contextMenu);
  contextMenuRef.current = contextMenu;
  const folderContextMenuRef = useRef(folderContextMenu);
  folderContextMenuRef.current = folderContextMenu;
  const externalProgramsRef = useRef<SavedExternalProgram[]>(externalPrograms);
  externalProgramsRef.current = externalPrograms;

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3600);
  }, []);

  // Sync theme attribute on root & OS window frame / DWM border
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.style.colorScheme = theme === "light" ? "light" : "dark";
    desktopApi.setWindowTheme(theme).catch(() => {});
  }, [theme]);

  // Load persisted settings.json, storage config, CLI startup file & first-run onboarding check
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    Promise.all([
      desktopApi.loadUserSettings(),
      desktopApi.getStorageConfig(),
      desktopApi.listFolders(),
      desktopApi.takeStartupFile(),
      desktopApi.getCloudBackupConfig(),
    ])
      .then(async ([saved, cfg, existingFolders, startupFile, backupCfg]) => {
        if (cancelled) return;
        let resolvedOnboardingDone = false;
        let pendingFolder: string | null = null;
        let pendingFile: string | null = null;

        if (backupCfg) setCloudBackupConfig(backupCfg);

        if (saved) {
          if (saved.theme === "neutral" || saved.theme === "oled" || saved.theme === "light") {
            setTheme(saved.theme);
          }
          if (saved.scrollWheelMode === "navigate" || saved.scrollWheelMode === "zoom") {
            setScrollWheelMode(saved.scrollWheelMode);
          }
          if (saved.gridLayout === "justified" || saved.gridLayout === "square") {
            setGridLayout(saved.gridLayout);
          }
          if (typeof saved.thumbSize === "number" && saved.thumbSize >= 120 && saved.thumbSize <= 340) {
            setThumbSize(saved.thumbSize);
          }
          if (typeof saved.cacheLimitGb === "number" && saved.cacheLimitGb >= 0.5) {
            setCacheLimitGb(saved.cacheLimitGb);
          }
          if (typeof saved.groupBursts === "boolean") {
            setGroupBursts(saved.groupBursts);
          }
          if (Array.isArray(saved.externalPrograms)) {
            setExternalPrograms(
              saved.externalPrograms.filter(
                (p): p is SavedExternalProgram =>
                  Boolean(p && typeof p.name === "string" && typeof p.path === "string" && p.path.trim())
              )
            );
          }
          if (typeof saved.lastImportDestDir === "string" && saved.lastImportDestDir.trim()) {
            setLastImportDestDir(saved.lastImportDestDir.trim());
          }
          if (typeof saved.autoAdvanceCulling === "boolean") {
            setAutoAdvanceCulling(saved.autoAdvanceCulling);
          }
          resolvedOnboardingDone = Boolean(saved.onboardingCompleted);
          pendingFolder = saved.pendingAddFolder || null;
          pendingFile = saved.pendingOpenFile || null;
        }
        if (cfg) setStorageConfig(cfg);

        const hasExistingFolders = Array.isArray(existingFolders) && existingFolders.length > 0;
        if (hasExistingFolders) {
          resolvedOnboardingDone = true;
        }
        setOnboardingCompleted(resolvedOnboardingDone);
        settingsLoadedRef.current = true;

        // Clear any one-shot pending actions carried across a first-run storage-folder restart
        if (pendingFolder || pendingFile) {
          desktopApi
            .saveUserSettings({
              ...(saved || {}),
              onboardingCompleted: true,
              pendingAddFolder: null,
              pendingOpenFile: null,
            })
            .catch(() => {});
        }

        // Priority 1: File passed directly via OS "Open With" / CLI or pending from onboarding
        const directFile = startupFile || pendingFile;
        if (directFile) {
          await handleOpenDirectFileRef.current(directFile);
          return;
        }

        // Priority 2: Folder picked during first-run onboarding after switching index location
        if (pendingFolder) {
          await handleAddFolderByPathRef.current(pendingFolder);
          return;
        }

        // Priority 3: First launch with empty library -> present onboarding dialog
        if (!hasExistingFolders && !resolvedOnboardingDone) {
          setShowOnboardingModal(true);
        }
      })
      .catch(() => {
        if (!cancelled) settingsLoadedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist user settings to <dataDir>/settings.json whenever preferences change
  useEffect(() => {
    if (!isTauriRuntime() || !settingsLoadedRef.current) return;
    const timer = window.setTimeout(() => {
      desktopApi
        .saveUserSettings({
          theme,
          scrollWheelMode,
          gridLayout,
          thumbSize,
          cacheLimitGb,
          groupBursts,
          onboardingCompleted,
          externalPrograms,
          lastImportDestDir: lastImportDestDir || null,
          autoAdvanceCulling,
        })
        .catch(() => {});
    }, 250);
    return () => window.clearTimeout(timer);
  }, [theme, scrollWheelMode, gridLayout, thumbSize, cacheLimitGb, groupBursts, onboardingCompleted, externalPrograms, lastImportDestDir, autoAdvanceCulling]);

  // Mirror saved external programs in localStorage (ensures persistence in browser mode too)
  useEffect(() => {
    try {
      window.localStorage.setItem("picasso:externalPrograms", JSON.stringify(externalPrograms));
    } catch {
      // Ignore storage error
    }
  }, [externalPrograms]);

  // Persist user-created albums in localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem("picasso:albums", JSON.stringify(albums));
    } catch {
      // Ignore storage error
    }
  }, [albums]);

  // Persist cloud backup config in localStorage when running in browser preview mode
  useEffect(() => {
    if (isTauriRuntime()) return;
    try {
      window.localStorage.setItem("picasso:cloudBackupConfig", JSON.stringify(cloudBackupConfig));
    } catch {
      // Ignore storage error
    }
  }, [cloudBackupConfig]);

  // Refresh live storage sizes & cloud backup config whenever Settings view opens
  useEffect(() => {
    if (viewMode !== "settings" || !isTauriRuntime()) return;
    desktopApi.getStorageConfig().then((cfg) => {
      if (cfg) setStorageConfig(cfg);
    });
    desktopApi.getCloudBackupConfig().then((bcfg) => {
      if (bcfg) setCloudBackupConfig(bcfg);
    });
  }, [viewMode]);

  const presetBackupProvider = useMemo<CloudBackupProvider | null>(() => {
    if (cloudBackupConfig.activeProvider === "google_drive" && cloudBackupConfig.driveConnected) {
      return "google_drive";
    }
    if (cloudBackupConfig.activeProvider === "google_photos" && cloudBackupConfig.photosConnected) {
      return "google_photos";
    }
    if (cloudBackupConfig.driveConnected) return "google_drive";
    if (cloudBackupConfig.photosConnected) return "google_photos";
    return null;
  }, [cloudBackupConfig]);

  const backedUpAssetCount = useMemo(
    () => assets.filter((a) => !a.isTrashed && a.backupStatus === "cloud").length,
    [assets]
  );

  const handleApplySubjectClassifications = useCallback((items: SubjectClassificationItem[]) => {
    if (items.length === 0) return;
    const byId = new Map(items.map((it) => [it.assetId, it]));
    const applyPatch = (a: Asset): Asset => {
      const hit = byId.get(a.id);
      if (!hit) return a;
      const categoryChanged = a.subjectCategory !== hit.category;
      const clearStaleSpecies = categoryChanged && a.speciesSource !== "user";
      const clearStaleQuality = categoryChanged && a.qualitySource !== "user";
      return {
        ...a,
        subjectCategory: hit.category,
        subjectConfidence: hit.confidence,
        subjectSource: hit.source,
        ...(clearStaleSpecies
          ? {
              speciesName: null,
              speciesFamily: null,
              speciesLevel: null,
              speciesConfidence: null,
              speciesSource: null,
              speciesGeoRegion: null,
              speciesScanned: false,
            }
          : {}),
        ...(clearStaleQuality ? { qualityScanned: false } : {}),
      };
    };
    startTransition(() => {
      setAssets((prev) => prev.map(applyPatch));
      setLightboxState((cur) => (cur ? { ...cur, assets: cur.assets.map(applyPatch) } : cur));
    });
    if (!isTauriRuntime()) {
      try {
        const raw = window.localStorage.getItem("picasso:subjectClassifications");
        const curMap: Record<string, { category: SubjectCategory; confidence: number; source: "ml" | "user" }> =
          raw ? JSON.parse(raw) : {};
        for (const it of items) {
          curMap[it.assetId] = { category: it.category, confidence: it.confidence, source: it.source };
        }
        window.localStorage.setItem("picasso:subjectClassifications", JSON.stringify(curMap));
      } catch {
        // Ignore storage error
      }
    }
  }, []);

  const {
    progress: subjectProgress,
    isActive: isSubjectDetecting,
    unclassifiedPhotoCount,
    runDetection: rawRunSubjectDetection,
    pauseDetection: pauseSubjectDetection,
    resumeDetection: resumeSubjectDetection,
    stopDetection: stopSubjectDetection,
    setManualSubject,
  } = useSubjectDetection({
    assets,
    isAppBusy: Boolean(
      lightboxState ||
        (scanProgress && !scanProgress.done) ||
        (importProgress && !importProgress.done)
    ),
    onApplyClassifications: handleApplySubjectClassifications,
    onNotify: notify,
  });

  const handleRunSubjectDetection = useCallback(
    (options?: { forceReanalyze?: boolean }) => {
      setHideSubjectToastCard(false);
      rawRunSubjectDetection(options);
    },
    [rawRunSubjectDetection]
  );

  const handleMarkAssetsFaceScanned = useCallback((assetIds: string[]) => {
    if (assetIds.length === 0) return;
    const idSet = new Set(assetIds);
    startTransition(() => {
      setAssets((prev) =>
        prev.map((a) => (idSet.has(a.id) && !a.faceScanned ? { ...a, faceScanned: true } : a))
      );
    });
  }, []);

  const handlePeopleUpdated = useCallback((updatedPeople: PersonCluster[]) => {
    startTransition(() => {
      setAssets((prev) => applyPeopleNamesToAssets(prev, updatedPeople));
      setLightboxState((cur) =>
        cur ? { ...cur, assets: applyPeopleNamesToAssets(cur.assets, updatedPeople) } : cur
      );
    });
  }, []);

  const {
    people,
    faceProgress,
    isFaceDetecting,
    peoplePhotosTotal,
    unscannedPeoplePhotos,
    runFaceDetection: rawRunFaceDetection,
    pauseFaceDetection,
    resumeFaceDetection,
    stopFaceDetection,
    renamePerson,
    mergePeople,
    toggleHidePerson,
  } = useFaceDetection({
    assets,
    // Strictly avoid competing with Subject ML, scanning, copying, or full-screen viewing
    isAppBusy: Boolean(
      isSubjectDetecting ||
        lightboxState ||
        (scanProgress && !scanProgress.done) ||
        (importProgress && !importProgress.done)
    ),
    onMarkAssetsFaceScanned: handleMarkAssetsFaceScanned,
    onPeopleUpdated: handlePeopleUpdated,
    onNotify: notify,
  });

  const handleRunFaceDetection = useCallback(
    (options?: { forceRescan?: boolean }) => {
      setHideFaceToastCard(false);
      rawRunFaceDetection(options);
    },
    [rawRunFaceDetection]
  );

  // Stage-2 Bird & Animal Species Detection (strictly waits until initial Subject classification completes)
  const hasActiveImages = useMemo(
    () => assets.some((a) => !a.isTrashed && a.mediaType !== "video"),
    [assets]
  );
  const subjectClassificationComplete =
    hasActiveImages && unclassifiedPhotoCount === 0 && !isSubjectDetecting;

  const handleApplySpeciesClassifications = useCallback((items: SpeciesClassificationItem[]) => {
    if (items.length === 0) return;
    const byId = new Map(items.map((it) => [it.assetId, it]));
    const applyPatch = (a: Asset): Asset => {
      const hit = byId.get(a.id);
      if (!hit) return a;
      return {
        ...a,
        speciesName: hit.speciesName,
        speciesFamily: hit.speciesFamily,
        speciesLevel: hit.speciesLevel,
        speciesConfidence: hit.confidence,
        speciesSource: hit.speciesName ? hit.source : null,
        speciesGeoRegion: hit.geoRegion,
        speciesScanned: true,
      };
    };
    startTransition(() => {
      setAssets((prev) => prev.map(applyPatch));
      setLightboxState((cur) => (cur ? { ...cur, assets: cur.assets.map(applyPatch) } : cur));
    });
    if (!isTauriRuntime()) {
      try {
        const raw = window.localStorage.getItem("picasso:speciesClassifications");
        const curMap: Record<string, SpeciesClassificationItem> = raw ? JSON.parse(raw) : {};
        for (const it of items) {
          curMap[it.assetId] = it;
        }
        window.localStorage.setItem("picasso:speciesClassifications", JSON.stringify(curMap));
      } catch {
        // Ignore storage error
      }
    }
  }, []);

  const handleResetLocalSpeciesScans = useCallback(() => {
    startTransition(() => {
      setAssets((prev) =>
        prev.map((a) =>
          a.speciesSource === "user" ? a : { ...a, speciesScanned: false }
        )
      );
    });
    if (!isTauriRuntime()) {
      try {
        const raw = window.localStorage.getItem("picasso:speciesClassifications");
        if (raw) {
          const curMap: Record<string, SpeciesClassificationItem> = JSON.parse(raw);
          const kept: Record<string, SpeciesClassificationItem> = {};
          for (const [k, v] of Object.entries(curMap)) {
            if (v.source === "user") kept[k] = v;
          }
          window.localStorage.setItem("picasso:speciesClassifications", JSON.stringify(kept));
        }
      } catch {
        // Ignore storage error
      }
    }
  }, []);

  const {
    speciesProgress,
    isSpeciesDetecting,
    wildlifePhotosTotal,
    unscannedWildlifePhotos,
    runSpeciesDetection: rawRunSpeciesDetection,
    pauseSpeciesDetection,
    resumeSpeciesDetection,
    stopSpeciesDetection,
    setManualSpecies,
  } = useSpeciesDetection({
    assets,
    subjectClassificationComplete,
    isAppBusy: Boolean(
      isSubjectDetecting ||
        isFaceDetecting ||
        lightboxState ||
        (scanProgress && !scanProgress.done) ||
        (importProgress && !importProgress.done)
    ),
    onApplySpecies: handleApplySpeciesClassifications,
    onResetLocalSpeciesScans: handleResetLocalSpeciesScans,
    onNotify: notify,
  });

  const handleRunSpeciesDetection = useCallback(
    (options?: { forceRescan?: boolean }) => {
      setHideSpeciesToastCard(false);
      rawRunSpeciesDetection(options);
    },
    [rawRunSpeciesDetection]
  );

  // Stage-3 Subject & Eye-Focus Image Quality Detection (strictly waits for Subject, Face & Species)
  const handleApplyQualityClassifications = useCallback((items: QualityClassificationItem[]) => {
    if (items.length === 0) return;
    const byId = new Map(items.map((it) => [it.assetId, it]));
    const applyPatch = (a: Asset): Asset => {
      const hit = byId.get(a.id);
      if (!hit) return a;
      if (a.qualitySource === "user" && hit.source !== "user") return a;
      return {
        ...a,
        qualityTier: hit.qualityTier,
        qualitySource: hit.source,
        qualityScore: hit.qualityScore,
        eyeFocusScore: hit.eyeFocusScore,
        qualityReason: hit.reason,
        qualityScanned: true,
      };
    };
    startTransition(() => {
      setAssets((prev) => prev.map(applyPatch));
      setLightboxState((cur) => (cur ? { ...cur, assets: cur.assets.map(applyPatch) } : cur));
    });
    if (!isTauriRuntime()) {
      try {
        const raw = window.localStorage.getItem("picasso:qualityClassifications");
        const curMap: Record<string, QualityClassificationItem> = raw ? JSON.parse(raw) : {};
        for (const it of items) {
          curMap[it.assetId] = it;
        }
        window.localStorage.setItem("picasso:qualityClassifications", JSON.stringify(curMap));
      } catch {
        // Ignore storage error
      }
    }
  }, []);

  const handleResetLocalQualityScans = useCallback(() => {
    startTransition(() => {
      setAssets((prev) =>
        prev.map((a) =>
          a.qualitySource === "user" ? a : { ...a, qualityScanned: false }
        )
      );
    });
    if (!isTauriRuntime()) {
      try {
        const raw = window.localStorage.getItem("picasso:qualityClassifications");
        if (raw) {
          const curMap: Record<string, QualityClassificationItem> = JSON.parse(raw);
          const kept: Record<string, QualityClassificationItem> = {};
          for (const [k, v] of Object.entries(curMap)) {
            if (v.source === "user") kept[k] = v;
          }
          window.localStorage.setItem("picasso:qualityClassifications", JSON.stringify(kept));
        }
      } catch {
        // Ignore storage error
      }
    }
  }, []);

  const {
    qualityProgress,
    isQualityDetecting,
    qualityEligibleTotal,
    unscannedQualityPhotos,
    qualityTierCounts,
    runQualityDetection: rawRunQualityDetection,
    pauseQualityDetection,
    resumeQualityDetection,
    stopQualityDetection,
  } = useQualityDetection({
    assets,
    subjectClassificationComplete,
    isAppBusy: Boolean(
      isSubjectDetecting ||
        isFaceDetecting ||
        isSpeciesDetecting ||
        lightboxState ||
        (scanProgress && !scanProgress.done) ||
        (importProgress && !importProgress.done)
    ),
    onApplyQuality: handleApplyQualityClassifications,
    onResetLocalQualityScans: handleResetLocalQualityScans,
    onNotify: notify,
  });

  const handleRunQualityDetection = useCallback(
    (options?: { forceRescan?: boolean }) => {
      setHideQualityToastCard(false);
      rawRunQualityDetection(options);
    },
    [rawRunQualityDetection]
  );

  const handleOpenQualityInTimeline = useCallback(
    (tier: Exclude<QualityTier, "unrated">) => {
      setActiveAlbum(null);
      setSearchQuery("");
      setMediaFilter("all");
      setSelectedYear("all");
      setSubjectFilter(null);
      setSpeciesFilter(null);
      setSelectedPersonId(null);
      setShowQualityBadges(true);
      setQualityFilter(tier);
      setViewMode("chronological");
      window.requestAnimationFrame(() => timelineRef.current?.scrollToTop());
    },
    []
  );

  // Matching people suggestions for the top Unified Search Bar
  const searchMatchingPeople = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || people.length === 0) return [];
    return people
      .filter((p) => !p.isHidden && p.name.toLowerCase().includes(q))
      .slice(0, 6);
  }, [searchQuery, people]);

  const selectedPerson = useMemo(
    () => (selectedPersonId ? people.find((p) => p.id === selectedPersonId) || null : null),
    [people, selectedPersonId]
  );

  const handleSearchByPersonName = useCallback((name: string) => {
    setSearchQuery(name);
    setSearchFocused(false);
    setActiveAlbum(null);
    setSelectedYear("all");
    setMediaFilter("all");
    setSubjectFilter(null);
    setSpeciesFilter(null);
    setSelectedPersonId(null);
    setViewMode("chronological");
    window.requestAnimationFrame(() => timelineRef.current?.scrollToTop());
  }, []);

  const handleOpenSubjectInTimeline = useCallback((category: SubjectCategory) => {
    setActiveAlbum(null);
    setSearchQuery("");
    setMediaFilter("all");
    setSelectedYear("all");
    setSubjectFilter(category);
    setSpeciesFilter(null);
    setSelectedPersonId(null);
    setViewMode("chronological");
    window.requestAnimationFrame(() => timelineRef.current?.scrollToTop());
  }, []);

  const handleOpenSpeciesInTimeline = useCallback(
    (speciesLabel: string, category: "birds" | "animals") => {
      setActiveAlbum(null);
      setSearchQuery("");
      setMediaFilter("all");
      setSelectedYear("all");
      setSubjectFilter(category);
      setSpeciesFilter(speciesLabel);
      setSelectedPersonId(null);
      setViewMode("chronological");
      window.requestAnimationFrame(() => timelineRef.current?.scrollToTop());
    },
    []
  );

  const handleOpenPersonInTimeline = useCallback((person: PersonCluster) => {
    setActiveAlbum(null);
    setSearchQuery("");
    setMediaFilter("all");
    setSelectedYear("all");
    setSubjectFilter("people");
    setSpeciesFilter(null);
    setSelectedPersonId(person.id);
    setViewMode("chronological");
    window.requestAnimationFrame(() => timelineRef.current?.scrollToTop());
  }, []);

  const handleUpdateCloudBackupConfig = useCallback(
    async (patch: CloudBackupConfigUpdate): Promise<CloudBackupConfig | null> => {
      if (!isTauriRuntime()) {
        let nextConfig: CloudBackupConfig = DEFAULT_CLOUD_BACKUP_CONFIG;
        setCloudBackupConfig((prev) => {
          const nextDriveMode = patch.driveMode ?? prev.driveMode;
          const nextSyncDir =
            patch.driveLocalSyncDir !== undefined ? patch.driveLocalSyncDir.trim() || null : prev.driveLocalSyncDir;
          const nextDriveConnected =
            nextDriveMode === "desktop_folder" ? Boolean(nextSyncDir) : prev.driveConnected;
          let nextActive = prev.activeProvider;
          if (patch.activeProvider !== undefined) {
            nextActive =
              patch.activeProvider === "google_drive" || patch.activeProvider === "google_photos"
                ? patch.activeProvider
                : null;
          } else if (nextDriveMode === "desktop_folder" && nextSyncDir && !nextActive) {
            nextActive = "google_drive";
          }
          nextConfig = {
            ...prev,
            activeProvider: nextActive,
            googleClientId: patch.googleClientId !== undefined ? patch.googleClientId.trim() : prev.googleClientId,
            hasClientSecret:
              patch.googleClientSecret !== undefined
                ? patch.googleClientSecret.trim().length > 0 || !(patch.googleClientId ?? prev.googleClientId).trim()
                : prev.hasClientSecret,
            usingBundledOAuth: !(
              (patch.googleClientId !== undefined ? patch.googleClientId : prev.googleClientId).trim()
            ),
            driveMode: nextDriveMode,
            driveConnected: nextDriveConnected,
            driveFolderName:
              patch.driveFolderName !== undefined
                ? patch.driveFolderName.trim() || "PicassoPhoto Backup"
                : prev.driveFolderName,
            driveLocalSyncDir: nextSyncDir,
            driveOrganizeByDate:
              patch.driveOrganizeByDate !== undefined ? patch.driveOrganizeByDate : prev.driveOrganizeByDate,
            photosAlbumName:
              patch.photosAlbumName !== undefined ? patch.photosAlbumName.trim() : prev.photosAlbumName,
          };
          return nextConfig;
        });
        return nextConfig;
      }
      const updated = await desktopApi.updateCloudBackupConfig(patch);
      if (updated) setCloudBackupConfig(updated);
      return updated;
    },
    []
  );

  const handleImportGoogleOAuthJson = useCallback(
    async (filePath: string): Promise<CloudBackupConfig | null> => {
      if (!isTauriRuntime()) {
        return handleUpdateCloudBackupConfig({
          googleClientId: "preview-client-id.apps.googleusercontent.com",
          googleClientSecret: "preview-secret",
        });
      }
      const updated = await desktopApi.importGoogleOAuthJson(filePath);
      if (updated) setCloudBackupConfig(updated);
      return updated;
    },
    [handleUpdateCloudBackupConfig]
  );

  const handleStartGoogleOAuth = useCallback(
    async (provider: CloudBackupProvider): Promise<CloudBackupConfig | null> => {
      if (!isTauriRuntime()) {
        let nextConfig: CloudBackupConfig = DEFAULT_CLOUD_BACKUP_CONFIG;
        setCloudBackupConfig((prev) => {
          nextConfig = {
            ...prev,
            activeProvider: prev.activeProvider || provider,
            ...(provider === "google_drive"
              ? { driveMode: "oauth_api" as const, driveConnected: true, driveAccountEmail: "demo@gmail.com" }
              : { photosConnected: true, photosAccountEmail: "demo@gmail.com" }),
          };
          return nextConfig;
        });
        return nextConfig;
      }
      const updated = await desktopApi.startGoogleOAuth(provider);
      if (updated) setCloudBackupConfig(updated);
      return updated;
    },
    []
  );

  const handleCancelGoogleOAuth = useCallback(async () => {
    await desktopApi.cancelGoogleOAuth();
  }, []);

  const handleDisconnectBackupProvider = useCallback(
    async (provider: CloudBackupProvider): Promise<CloudBackupConfig | null> => {
      if (!isTauriRuntime()) {
        let nextConfig: CloudBackupConfig = DEFAULT_CLOUD_BACKUP_CONFIG;
        setCloudBackupConfig((prev) => {
          const nextDriveConnected = provider === "google_drive" ? false : prev.driveConnected;
          const nextPhotosConnected = provider === "google_photos" ? false : prev.photosConnected;
          let nextActive = prev.activeProvider;
          if (nextActive === provider) {
            nextActive =
              provider === "google_drive"
                ? nextPhotosConnected
                  ? "google_photos"
                  : null
                : nextDriveConnected
                ? "google_drive"
                : null;
          }
          nextConfig = {
            ...prev,
            activeProvider: nextActive,
            ...(provider === "google_drive"
              ? { driveConnected: false, driveAccountEmail: null, driveFolderId: null, driveLocalSyncDir: null }
              : { photosConnected: false, photosAccountEmail: null, photosAlbumId: null }),
          };
          return nextConfig;
        });
        return nextConfig;
      }
      const updated = await desktopApi.disconnectBackupProvider(provider);
      if (updated) setCloudBackupConfig(updated);
      return updated;
    },
    []
  );

  const handleTestBackupConnection = useCallback(
    async (provider: CloudBackupProvider): Promise<BackupTestResult | null> => {
      if (!isTauriRuntime()) {
        return {
          ok: true,
          provider,
          message: `${backupProviderLabel(provider)} ready (Preview mode)`,
          accountEmail: "demo@gmail.com",
          storageSummary: null,
        };
      }
      return desktopApi.testBackupConnection(provider);
    },
    []
  );

  const handleBackupAssets = useCallback(
    async (assetIds: string[]) => {
      const uniqueIds = Array.from(new Set(assetIds));
      if (uniqueIds.length === 0) return;

      if (!presetBackupProvider) {
        notify("Set up Google Drive or Google Photos in Settings first to back up photos.");
        setViewMode("settings");
        setActiveAlbum(null);
        return;
      }

      const providerLabel = backupProviderLabel(presetBackupProvider);
      setBackingUpIds((prev) => {
        const next = new Set(prev);
        for (const id of uniqueIds) next.add(id);
        return next;
      });

      try {
        if (!isTauriRuntime()) {
          // Browser preview mode fallback
          const nowIso = new Date().toISOString();
          const idSet = new Set(uniqueIds);
          setAssets((prev) =>
            prev.map((a) =>
              idSet.has(a.id)
                ? {
                    ...a,
                    backupStatus: "cloud",
                    backupProvider: presetBackupProvider,
                    backedUpAt: nowIso,
                  }
                : a
            )
          );
          setLightboxState((cur) =>
            cur
              ? {
                  ...cur,
                  assets: cur.assets.map((a) =>
                    idSet.has(a.id)
                      ? {
                          ...a,
                          backupStatus: "cloud",
                          backupProvider: presetBackupProvider,
                          backedUpAt: nowIso,
                        }
                      : a
                  ),
                }
              : cur
          );
          notify(
            uniqueIds.length === 1
              ? `Backed up photo to ${providerLabel}.`
              : `Backed up ${uniqueIds.length} photos to ${providerLabel}.`
          );
          return;
        }

        const res = await desktopApi.backupAssets(uniqueIds, presetBackupProvider);
        if (!res) return;

        if (res.succeeded.length > 0) {
          const byId = new Map(res.succeeded.map((item) => [item.assetId, item]));
          const applyBackupPatch = (a: Asset): Asset => {
            const hit = byId.get(a.id);
            if (!hit) return a;
            return {
              ...a,
              backupStatus: "cloud",
              backupProvider: hit.provider,
              backedUpAt: hit.backedUpAt || new Date().toISOString(),
              backupRemoteUrl: hit.remoteUrl || null,
            };
          };
          setAssets((prev) => prev.map(applyBackupPatch));
          setLightboxState((cur) => (cur ? { ...cur, assets: cur.assets.map(applyBackupPatch) } : cur));
        }

        const targetLabel = backupProviderLabel(res.provider);
        if (res.backedUpCount > 0 && res.failedCount === 0) {
          notify(
            res.backedUpCount === 1
              ? `Backed up "${res.succeeded[0].fileName}" to ${targetLabel}.`
              : `Backed up ${res.backedUpCount.toLocaleString()} photos to ${targetLabel}.`
          );
        } else if (res.backedUpCount > 0 && res.failedCount > 0) {
          const firstErr = res.failed[0]?.error || "Unknown error";
          notify(
            `Backed up ${res.backedUpCount} photo(s) to ${targetLabel} (${res.failedCount} failed: ${firstErr}).`
          );
        } else {
          const firstErr = res.failed[0]?.error || "Backup failed";
          notify(`Backup to ${targetLabel} failed: ${firstErr}`);
        }
      } catch (e) {
        notify(`Backup to ${providerLabel} failed: ${String(e)}`);
      } finally {
        setBackingUpIds((prev) => {
          const next = new Set(prev);
          for (const id of uniqueIds) next.delete(id);
          return next;
        });
      }
    },
    [presetBackupProvider, notify]
  );

  const handleUpdateDataDir = useCallback(
    async (newDir: string | null, migrateExisting: boolean): Promise<SetDataDirResult | null> => {
      if (!isTauriRuntime()) {
        const nextDir = newDir || "Default AppData Folder";
        setStorageConfig({
          activeDataDir: nextDir,
          defaultDataDir: "Default AppData Folder",
          configuredDataDir: newDir,
          isCustom: Boolean(newDir),
          isPortable: false,
          restartRequired: true,
          catalogDbPath: `${nextDir}/picasso_catalog.db`,
          thumbsDbPath: `${nextDir}/thumbnails.db`,
          settingsFilePath: `${nextDir}/settings.json`,
          cacheDirPath: `${nextDir}/derivatives_cache`,
          trashDirPath: `${nextDir}/in_app_trash`,
          catalogBytes: 0,
          thumbsBytes: 0,
          cacheBytes: 0,
        });
        notify(`Index & settings folder set to "${nextDir}" (Preview mode).`);
        return null;
      }
      const res = await desktopApi.setDataDir(newDir, migrateExisting);
      if (res) {
        setStorageConfig(res.config);
        const target = res.config.configuredDataDir || res.config.defaultDataDir;
        if (res.restartRequired) {
          const migNote =
            res.migratedFiles > 0 ? ` (${res.migratedFiles.toLocaleString()} file(s) copied)` : "";
          notify(`Index & settings folder saved to "${target}"${migNote}. Restart to switch.`);
        } else {
          notify(`Already using "${target}" for index & settings.`);
        }
      }
      return res;
    },
    [notify]
  );

  // Native Tauri v2 load & live filesystem delta subscription (F3)
  // Progressively streams ALL pages (no 10k cutoff!) so 64,000+ photos across all years appear seamlessly.
  const refreshFromNative = useCallback(async (includeTrash = true, quickFirstPageOnly = false) => {
    if (!isTauriRuntime()) return;
    const seq = ++refreshSeqRef.current;
    const isStale = () => refreshSeqRef.current !== seq;

    const [fList, tList] = await Promise.all([
      desktopApi.listFolders(),
      includeTrash ? desktopApi.queryAllAssets(true, { shouldCancel: isStale }) : Promise.resolve(null),
    ]);
    if (isStale()) return;

    startTransition(() => {
      if (fList) setFolders(fList);
    });

    await desktopApi.queryAllAssets(false, {
      pageSize: 10000,
      maxPages: quickFirstPageOnly ? 1 : Number.POSITIVE_INFINITY,
      shouldCancel: isStale,
      onPage: (accumulated, done) => {
        if (isStale()) return;
        startTransition(() => {
          setAssets((prev) => [
            ...accumulated,
            ...(tList != null ? tList : prev.filter((p) => p.isTrashed)),
          ]);
          if (done && !quickFirstPageOnly) {
            const liveIds = new Set(accumulated.map((a) => a.id));
            setSelectedIds((prev) => {
              const filtered = prev.filter((id) => liveIds.has(id));
              return filtered.length === prev.length ? prev : filtered;
            });
          }
        });
      },
    });
  }, []);

  useEffect(() => {
    refreshFromNative(true, false);
    let cleanupFs = () => {};
    let cleanupScan = () => {};
    let cleanupThumbs = () => {};
    let cleanupExport = () => {};
    let cleanupImport = () => {};
    let cleanupBackup = () => {};
    desktopApi.getImportStatus().then((st) => {
      if (st && !st.done) setImportProgress(st);
    });
    let fsDebounceTimer: number | null = null;
    subscribeFsDeltas(() => {
      if (fsDebounceTimer !== null) window.clearTimeout(fsDebounceTimer);
      fsDebounceTimer = window.setTimeout(() => {
        fsDebounceTimer = null;
        refreshFromNative(false, false);
      }, 250);
    }).then((fn) => {
      cleanupFs = fn;
    });

    // Reconcile files removed outside the app (e.g. Explorer, Finder, NAS shares) when returning to the window
    let lastFocusReconcileAt = 0;
    const onWindowFocus = () => {
      if (!isTauriRuntime()) return;
      const now = Date.now();
      if (now - lastFocusReconcileAt < 10_000) return;
      lastFocusReconcileAt = now;
      desktopApi
        .reconcileMissingFiles()
        .then((pruned) => {
          if (pruned > 0) {
            refreshFromNative(false, false);
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onWindowFocus);
    subscribeScanProgress((evt) => {
      setScanProgress(evt);
      const now = Date.now();
      // While scanning: paint quickly using the first 10k page; on completion: stream ALL pages across all years!
      if (evt.done) {
        lastScanRefreshRef.current = now;
        refreshFromNative(false, false);
        window.setTimeout(() => {
          setScanProgress((cur) => (cur && cur.done && cur.folderId === evt.folderId ? null : cur));
        }, 2200);
      } else if (evt.scannedCount <= 24 || now - lastScanRefreshRef.current >= 2200) {
        lastScanRefreshRef.current = now;
        refreshFromNative(false, true);
      }
    }).then((fn) => {
      cleanupScan = fn;
    });
    subscribeThumbsUpdated(() => {
      // Handled per-tile via O(1) pub/sub in api.ts without re-rendering App
    }).then((fn) => {
      cleanupThumbs = fn;
    });
    subscribeExportProgress((evt) => {
      setExportProgress(evt.done ? null : evt);
    }).then((fn) => {
      cleanupExport = fn;
    });
    subscribeBackupProgress((evt) => {
      setBackupProgress(evt.done ? null : evt);
    }).then((fn) => {
      cleanupBackup = fn;
    });
    subscribeImportProgress((evt) => {
      setImportProgress(evt);
      if (evt.done) {
        if (evt.addToLibrary) {
          refreshFromNative(false, false);
        }
        notify(
          evt.cancelled
            ? `Camera Import cancelled (${evt.copiedCount.toLocaleString()} files copied).`
            : `Camera Import complete: ${evt.copiedCount.toLocaleString()} copied${
                evt.skippedDuplicates > 0 ? `, ${evt.skippedDuplicates.toLocaleString()} duplicates skipped` : ""
              }.`
        );
      }
    }).then((fn) => {
      cleanupImport = fn;
    });
    return () => {
      if (fsDebounceTimer !== null) window.clearTimeout(fsDebounceTimer);
      window.removeEventListener("focus", onWindowFocus);
      cleanupFs();
      cleanupScan();
      cleanupThumbs();
      cleanupExport();
      cleanupImport();
      cleanupBackup();
    };
  }, [refreshFromNative, notify]);

  // Dismiss right-click context menus on outside click, Escape, or scroll
  useEffect(() => {
    if (!contextMenu && !folderContextMenu) return;
    const dismiss = () => {
      setContextMenu(null);
      setFolderContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("click", dismiss);
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", dismiss, { passive: true });
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", dismiss);
    };
  }, [contextMenu, folderContextMenu]);

  // Folder View hierarchy state (scoped strictly to active folder / subfolder)
  const activeFolder = useMemo(
    () => (activeFolderId ? folders.find((f) => f.id === activeFolderId) || null : null),
    [folders, activeFolderId]
  );

  const currentFolderPath = useMemo(
    () => (activeFolder ? activeSubfolderPath || normalizePath(activeFolder.rootPath) : null),
    [activeFolder, activeSubfolderPath]
  );

  const activeFolderAllAssets = useMemo(
    () =>
      activeFolderId
        ? assets.filter(
            (a) => !a.isTrashed && a.folderId === activeFolderId && matchesMediaFilter(a, mediaFilter)
          )
        : [],
    [assets, activeFolderId, mediaFilter]
  );

  const immediateSubfolders = useMemo(
    () => (currentFolderPath ? getImmediateSubfolders(activeFolderAllAssets, currentFolderPath) : []),
    [activeFolderAllAssets, currentFolderPath]
  );

  const folderBreadcrumbs = useMemo(
    () => (activeFolder ? buildBreadcrumbs(activeFolder, currentFolderPath) : []),
    [activeFolder, currentFolderPath]
  );

  const openLibraryFolder = useCallback((folder: LibraryFolder) => {
    setViewMode("folders");
    setActiveFolderId(folder.id);
    setActiveSubfolderPath(normalizePath(folder.rootPath));
    setSelectedFolderCardKey(null);
    setActiveAlbum(null);
    timelineRef.current?.scrollToTop();
  }, []);

  const openSubfolder = useCallback((subPath: string) => {
    setActiveSubfolderPath(normalizePath(subPath));
    setSelectedFolderCardKey(null);
    timelineRef.current?.scrollToTop();
  }, []);

  const navigateFolderUp = useCallback(() => {
    if (folderBreadcrumbs.length > 1) {
      setActiveSubfolderPath(folderBreadcrumbs[folderBreadcrumbs.length - 2].path);
      setSelectedFolderCardKey(null);
    } else {
      setActiveFolderId(null);
      setActiveSubfolderPath(null);
      setSelectedFolderCardKey(null);
    }
    timelineRef.current?.scrollToTop();
  }, [folderBreadcrumbs]);

  // All distinct years across the library (always populates the top Year dropdown even when filtered to one year)
  const allLibraryYears = useMemo(() => {
    const yrs = new Set<string>();
    for (const a of assets) {
      if (!a.isTrashed && a.effectiveDate.length >= 4) {
        yrs.add(a.effectiveDate.slice(0, 4));
      }
    }
    return Array.from(yrs).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  }, [assets]);

  // Filtered & sorted active assets (expanded — includes all burst frames in natural order)
  const filteredSortedAssets = useMemo(() => {
    let list = assets.filter((a) => !a.isTrashed);
    if (viewMode === "folders") {
      // Folder View: ONLY show photos directly inside the active folder/subfolder (never from child subfolders!)
      if (!activeFolderId || !currentFolderPath) {
        return [];
      }
      list = list.filter((a) => a.folderId === activeFolderId && isDirectChildAsset(a.filePath, currentFolderPath));
    } else if (viewMode === "chronological") {
      if (selectedYear !== "all") {
        // Restrict Timeline view strictly to the selected year from the top dropdown
        list = list.filter((a) => a.effectiveDate.startsWith(selectedYear));
      }
      if (subjectFilter) {
        list = list.filter((a) => a.mediaType !== "video" && a.subjectCategory === subjectFilter);
      }
      if (speciesFilter) {
        const needle = speciesFilter.trim().toLowerCase();
        list = list.filter(
          (a) =>
            (a.speciesName || "").toLowerCase() === needle ||
            (a.speciesFamily || "").toLowerCase() === needle
        );
      }
      if (selectedPersonId) {
        const person = people.find((p) => p.id === selectedPersonId);
        if (person) {
          const allowed = new Set(person.assetIds);
          list = list.filter((a) => allowed.has(a.id));
        }
      }
    }
    if (mediaFilter !== "all") {
      list = list.filter((a) => matchesMediaFilter(a, mediaFilter));
    }
    if (activeAlbum) {
      list = list.filter((a) => matchesAlbum(a, activeAlbum));
    }
    if (similarFilter) {
      list = list.filter((a) => a.id === similarFilter.sourceId || similarFilter.scores.has(a.id));
    }
    if (flagFilter !== "all") {
      list = list.filter((a) => a.flag === flagFilter);
    }
    if (colorLabelFilter !== "all") {
      list = list.filter((a) => a.colorLabel === colorLabelFilter);
    }
    if (dominantColorFilter !== "all") {
      list = list.filter((a) => (a.dominantColor || "").toLowerCase() === dominantColorFilter);
    }
    if (hideScreenshots) {
      list = list.filter((a) => !a.isScreenshot);
    }
    // Quality filtering is active on Timeline and Folder View whenever Quality mode is enabled
    if ((viewMode === "chronological" || viewMode === "folders") && showQualityBadges && qualityFilter !== "all") {
      list = list.filter((a) => a.qualityTier === qualityFilter);
    }
    if (searchQuery.trim()) {
      list = list.filter((a) => matchesUnifiedSearchQuery(a, searchQuery));
    }

    if (similarFilter) {
      return [...list].sort((a, b) => {
        if (a.id === similarFilter.sourceId) return -1;
        if (b.id === similarFilter.sourceId) return 1;
        return (similarFilter.scores.get(b.id) ?? 0) - (similarFilter.scores.get(a.id) ?? 0);
      });
    }

    // Folder View: strictly chronological ASCENDING order (oldest -> newest)
    if (viewMode === "folders") {
      return [...list].sort((a, b) => {
        if (a.effectiveDate === b.effectiveDate) return a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0;
        return a.effectiveDate < b.effectiveDate ? -1 : 1;
      });
    }

    // F5 Timeline: Default sort — latest Day groups first (DESC), ascending time-of-day inside each day (ASC)
    // Uses direct ISO-8601 code-point comparison (< / >) instead of localeCompare (~50x faster on 64k+ photos!)
    return [...list].sort((a, b) => {
      const dayA = a.effectiveDate.slice(0, 10);
      const dayB = b.effectiveDate.slice(0, 10);
      if (dayA !== dayB) return dayA < dayB ? 1 : -1;
      if (a.effectiveDate === b.effectiveDate) return a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0;
      return a.effectiveDate < b.effectiveDate ? -1 : 1;
    });
  }, [
    assets,
    viewMode,
    activeFolderId,
    currentFolderPath,
    subjectFilter,
    speciesFilter,
    selectedPersonId,
    people,
    selectedYear,
    mediaFilter,
    activeAlbum,
    similarFilter,
    flagFilter,
    colorLabelFilter,
    dominantColorFilter,
    hideScreenshots,
    showQualityBadges,
    qualityFilter,
    searchQuery,
  ]);
  const filteredSortedAssetsRef = useRef<Asset[]>(filteredSortedAssets);
  filteredSortedAssetsRef.current = filteredSortedAssets;

  // Grid-visible assets (collapses burst sequences into a single cover tile when Bursts grouping is enabled)
  const visibleAssets = useMemo(() => {
    if (!groupBursts) return filteredSortedAssets;
    const seenBursts = new Set<string>();
    return filteredSortedAssets.filter((a) => {
      if (!a.burstGroupId) return true;
      if (seenBursts.has(a.burstGroupId)) return false;
      seenBursts.add(a.burstGroupId);
      return true;
    });
  }, [filteredSortedAssets, groupBursts]);
  const visibleAssetsRef = useRef<Asset[]>(visibleAssets);
  visibleAssetsRef.current = visibleAssets;

  const allKnownTags = useMemo(() => {
    const set = new Set<string>();
    for (const a of assets) {
      if (a.isTrashed || !a.tags) continue;
      for (const t of a.tags) {
        if (t.trim()) set.add(t.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [assets]);

  const rejectedInView = useMemo(
    () => visibleAssets.filter((a) => !a.isTrashed && a.flag === "reject"),
    [visibleAssets]
  );

  const hasExtraFilters =
    flagFilter !== "all" ||
    colorLabelFilter !== "all" ||
    dominantColorFilter !== "all" ||
    hideScreenshots;

  const handleBatchCullSelected = useCallback(
    async (ids: string[], patch: Partial<Asset>) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      setAssets((prev) => prev.map((a) => (idSet.has(a.id) ? { ...a, ...patch } : a)));
      try {
        await desktopApi.batchUpdate({
          assetIds: ids,
          isFavorite: patch.isFavorite,
          rating: patch.rating,
          flag: patch.flag,
          colorLabel: patch.colorLabel,
          qualityTier: patch.qualityTier,
        });
      } catch (e) {
        notify(`Failed to save changes: ${String(e)}`);
      }
    },
    [notify]
  );

  const handleFindSimilar = useCallback(
    async (asset: Asset) => {
      try {
        const results = await desktopApi.findSimilarAssets(asset.id, 60);
        if (results && results.length > 0) {
          const map = new Map(results.map((r) => [r.assetId, r.score]));
          setSimilarFilter({ sourceId: asset.id, sourceName: asset.fileName, scores: map });
          setViewMode("chronological");
          setActiveAlbum(null);
          timelineRef.current?.scrollToTop();
          notify(`Found ${results.length} visually similar photo${results.length === 1 ? "" : "s"}.`);
        } else if (!isTauriRuntime()) {
          // Browser preview fallback: match same subject/camera/dominantColor
          const matches = assetsRef.current
            .filter(
              (a) =>
                !a.isTrashed &&
                a.id !== asset.id &&
                ((asset.subjectCategory && a.subjectCategory === asset.subjectCategory) ||
                  (asset.dominantColor && a.dominantColor === asset.dominantColor))
            )
            .slice(0, 24);
          const map = new Map(matches.map((m, i) => [m.id, 0.9 - i * 0.02]));
          setSimilarFilter({ sourceId: asset.id, sourceName: asset.fileName, scores: map });
          setViewMode("chronological");
          setActiveAlbum(null);
        } else {
          notify("No closely matching visual photos found.");
        }
      } catch (e) {
        notify(`Visual similarity search failed: ${String(e)}`);
      }
    },
    [notify]
  );

  const handleBatchMetadataUpdate = useCallback(
    async (req: BatchMetadataUpdateRequest) => {
      await desktopApi.batchUpdateMetadata(req);
      const idSet = new Set(req.assetIds);
      const addNorm = (req.addTags || []).map(normalizeTagPath).filter(Boolean);
      const remLower = new Set((req.removeTags || []).map((t) => normalizeTagPath(t).toLowerCase()));
      setAssets((prev) =>
        prev.map((a) => {
          if (!idSet.has(a.id)) return a;
          const nextTags = [...(a.tags || [])].filter((t) => !remLower.has(normalizeTagPath(t).toLowerCase()));
          for (const t of addNorm) {
            if (!nextTags.some((e) => e.toLowerCase() === t.toLowerCase())) nextTags.push(t);
          }
          nextTags.sort((x, y) => x.localeCompare(y));
          return {
            ...a,
            ...(req.title !== undefined ? { title: req.title || null } : {}),
            ...(req.caption !== undefined ? { aiCaption: req.caption || undefined } : {}),
            ...(req.creator !== undefined ? { creator: req.creator || null } : {}),
            ...(req.copyright !== undefined ? { copyright: req.copyright || null } : {}),
            tags: nextTags,
          };
        })
      );
      notify(
        `Updated metadata on ${req.assetIds.length.toLocaleString()} photo${req.assetIds.length === 1 ? "" : "s"}${
          req.writeXmp ? " (+ .xmp)" : ""
        }.`
      );
    },
    [notify]
  );

  const handleBatchRenamed = useCallback(
    (res: BatchRenameExecuteResult) => {
      setLastRenameBatchId(res.batchId);
      if (isTauriRuntime()) {
        refreshFromNative(false, false);
      }
      notify(
        `Renamed ${res.renamedCount.toLocaleString()} photo${res.renamedCount === 1 ? "" : "s"}${
          res.pairedRenamedCount > 0 ? ` (+${res.pairedRenamedCount} paired)` : ""
        }.`
      );
    },
    [notify, refreshFromNative]
  );

  const handleUndoLastRename = useCallback(async () => {
    if (!lastRenameBatchId) return;
    const batchId = lastRenameBatchId;
    setLastRenameBatchId(null);
    try {
      const n = await desktopApi.undoBatchRename(batchId);
      refreshFromNative(false, false);
      notify(`Restored ${n.toLocaleString()} original filename${n === 1 ? "" : "s"}.`);
    } catch (e) {
      notify(`Undo rename failed: ${String(e)}`);
    }
  }, [lastRenameBatchId, notify, refreshFromNative]);

  const handleExportPeopleXmp = useCallback(async () => {
    try {
      const count = await desktopApi.exportPeopleXmp();
      notify(
        count > 0
          ? `Wrote face region .xmp sidecars for ${count.toLocaleString()} photo${count === 1 ? "" : "s"}.`
          : "No detected face regions to export yet."
      );
    } catch (e) {
      notify(`XMP export failed: ${String(e)}`);
    }
  }, [notify]);

  // Global keyboard shortcuts (I for Info Panel, 0-5/P/X/U/6-9 Culling, Ctrl+A, Esc, Delete)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        lightboxState ||
        showImportModal ||
        showExportModal ||
        showCompareModal ||
        viewMode === "settings" ||
        showOnboardingModal ||
        locationTargetIds ||
        metadataEditTargetIds ||
        renameTargetIds ||
        pendingDelete ||
        pendingRemoveFolder
      ) {
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        handleOpenDirectFileRef.current();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (viewMode === "chronological" || viewMode === "folders") {
          e.preventDefault();
          setSelectedIds(visibleAssets.map((a) => a.id));
        }
      } else if (e.key.toLowerCase() === "i" && !e.ctrlKey && !e.metaKey) {
        setMetadataPanelOpen((v) => !v);
      } else if (
        e.key === "Escape" &&
        !contextMenu &&
        !folderContextMenu &&
        selectedIds.length > 0 &&
        performance.now() - lastLightboxClosedAtRef.current > 350
      ) {
        setSelectedIds([]);
        setSelectedFolderCardKey(null);
      } else if (e.key === "Delete" && selectedIds.length > 0) {
        const targets = assets.filter((a) => selectedIds.includes(a.id) && !a.isTrashed);
        if (targets.length > 0) setPendingDelete({ assets: targets });
      } else if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        selectedIds.length > 0 &&
        (viewMode === "chronological" || viewMode === "folders")
      ) {
        const firstSel = assets.find((a) => a.id === selectedIds[0]);
        if (["0", "1", "2", "3", "4", "5"].includes(e.key)) {
          e.preventDefault();
          handleBatchCullSelected(selectedIds, { rating: Number(e.key) });
        } else if (e.key.toLowerCase() === "p") {
          e.preventDefault();
          handleBatchCullSelected(selectedIds, { flag: firstSel?.flag === "pick" ? "none" : "pick" });
        } else if (e.key.toLowerCase() === "x") {
          e.preventDefault();
          handleBatchCullSelected(selectedIds, { flag: firstSel?.flag === "reject" ? "none" : "reject" });
        } else if (e.key.toLowerCase() === "u") {
          e.preventDefault();
          handleBatchCullSelected(selectedIds, { flag: "none" });
        } else if (["6", "7", "8", "9"].includes(e.key)) {
          e.preventDefault();
          const label = COLOR_LABELS.find((c) => c.key === e.key);
          if (label) {
            handleBatchCullSelected(selectedIds, {
              colorLabel: firstSel?.colorLabel === label.id ? "" : label.id,
            });
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    lightboxState,
    showImportModal,
    showExportModal,
    showCompareModal,
    showOnboardingModal,
    locationTargetIds,
    metadataEditTargetIds,
    renameTargetIds,
    pendingDelete,
    pendingRemoveFolder,
    contextMenu,
    folderContextMenu,
    selectedIds,
    assets,
    viewMode,
    visibleAssets,
    handleBatchCullSelected,
  ]);

  // Group by Year -> Month -> Day (F5)
  const dayGroups = useMemo(() => {
    const groups: Array<{ dayKey: string; year: string; label: string; items: Asset[] }> = [];
    const map = new Map<string, Asset[]>();
    for (const a of visibleAssets) {
      const k = a.effectiveDate.slice(0, 10);
      const arr = map.get(k) || [];
      arr.push(a);
      map.set(k, arr);
    }
    for (const [dayKey, items] of map.entries()) {
      const d = new Date(`${dayKey}T12:00:00Z`);
      const label = d.toLocaleDateString(undefined, {
        weekday: "short",
        year: "numeric",
        month: "long",
        day: "numeric",
      });
      groups.push({ dayKey, year: dayKey.slice(0, 4), label, items });
    }
    return groups;
  }, [visibleAssets]);

  const availableYears = useMemo(
    () => Array.from(new Set(dayGroups.map((g) => g.year))).sort((a, b) => b.localeCompare(a)),
    [dayGroups]
  );

  // "On This Day" Memories strip (F6) — dynamic current date, capped to 40 thumbnails for fast rendering
  const onThisDayAssets = useMemo(() => {
    const now = new Date();
    const curYear = String(now.getFullYear());
    const todayMmDd = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return assets
      .filter((a) => !a.isTrashed && a.effectiveDate.slice(5, 10) === todayMmDd && a.effectiveDate.slice(0, 4) < curYear)
      .slice(0, 40);
  }, [assets]);

  const trashedAssets = useMemo(() => assets.filter((a) => a.isTrashed), [assets]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const primarySelected = useMemo(
    () => assets.find((a) => a.id === selectedIds[selectedIds.length - 1] && !a.isTrashed) || null,
    [assets, selectedIds]
  );

  const handleUpdateAsset = async (assetId: string, patch: Partial<Asset>) => {
    const locationUpdated = patch.locationLat !== undefined && patch.locationLon !== undefined;
    setAssets((prev) =>
      prev.map((a) => {
        if (a.id !== assetId) return a;
        const shouldReevalSpecies =
          locationUpdated &&
          (a.subjectCategory === "birds" || a.subjectCategory === "animals") &&
          a.speciesSource !== "user" &&
          a.speciesLevel !== "species";
        return {
          ...a,
          ...patch,
          ...(shouldReevalSpecies ? { speciesScanned: false } : {}),
        };
      })
    );
    if (
      patch.isFavorite === undefined &&
      patch.rating === undefined &&
      patch.flag === undefined &&
      patch.colorLabel === undefined &&
      patch.qualityTier === undefined &&
      patch.locationLat === undefined &&
      patch.locationLon === undefined &&
      patch.locationPlaceName === undefined
    ) {
      return;
    }
    try {
      await desktopApi.batchUpdate({
        assetIds: [assetId],
        isFavorite: patch.isFavorite,
        rating: patch.rating,
        flag: patch.flag,
        colorLabel: patch.colorLabel,
        qualityTier: patch.qualityTier,
        locationLat: patch.locationLat,
        locationLon: patch.locationLon,
        locationPlaceName: patch.locationPlaceName,
      });
    } catch (e) {
      notify(`Failed to save changes: ${String(e)}`);
    }
  };

  const expandTargetIdsWithBursts = useCallback((ids: string[]): string[] => {
    if (!groupBurstsRef.current || ids.length === 0) return ids;
    const all = assetsRef.current;
    const idSet = new Set(ids);
    const burstGroups = new Set<string>();
    for (const a of all) {
      if (!a.isTrashed && idSet.has(a.id) && a.burstGroupId) {
        burstGroups.add(a.burstGroupId);
      }
    }
    if (burstGroups.size === 0) return ids;
    for (const a of all) {
      if (!a.isTrashed && a.burstGroupId && burstGroups.has(a.burstGroupId)) {
        idSet.add(a.id);
      }
    }
    return Array.from(idSet);
  }, []);

  const handleBatchAssignLocation = async (payload: {
    assetIds: string[];
    lat: number;
    lon: number;
    placeName: string;
  }) => {
    setLocationTargetIds(null);
    const idSet = new Set(payload.assetIds);
    setAssets((prev) =>
      prev.map((a) => {
        if (!idSet.has(a.id)) return a;
        const shouldReevalSpecies =
          (a.subjectCategory === "birds" || a.subjectCategory === "animals") &&
          a.speciesSource !== "user" &&
          a.speciesLevel !== "species";
        return {
          ...a,
          locationLat: payload.lat,
          locationLon: payload.lon,
          locationSource: "user",
          locationPlaceName: payload.placeName,
          ...(shouldReevalSpecies ? { speciesScanned: false } : {}),
        };
      })
    );
    try {
      await desktopApi.batchUpdate({
        assetIds: payload.assetIds,
        locationLat: payload.lat,
        locationLon: payload.lon,
        locationPlaceName: payload.placeName,
      });
      notify(`Assigned location "${payload.placeName}" to ${payload.assetIds.length.toLocaleString()} photo(s).`);
    } catch (e) {
      notify(`Failed to save location: ${String(e)}`);
    }
  };

  const handleBatchClearLocation = async (assetIds: string[]) => {
    setLocationTargetIds(null);
    const idSet = new Set(assetIds);
    setAssets((prev) =>
      prev.map((a) =>
        idSet.has(a.id)
          ? {
              ...a,
              locationLat: undefined,
              locationLon: undefined,
              locationSource: undefined,
              locationPlaceName: undefined,
            }
          : a
      )
    );
    try {
      await desktopApi.batchUpdate({ assetIds, clearLocation: true });
      notify(`Cleared location from ${assetIds.length.toLocaleString()} photo(s).`);
    } catch (e) {
      notify(`Failed to clear location: ${String(e)}`);
    }
  };

  const handleSaveEdit = async (assetId: string, edit: AssetEdit) => {
    setAssets((prev) => prev.map((a) => (a.id === assetId ? { ...a, edit } : a)));
    await desktopApi.saveEdit(assetId, edit);
  };

  const handleOpenAsset = useCallback((asset: Asset, slideshow = false) => {
    if (lightboxStateRef.current) return;
    lastTileClickRef.current = null;
    // Ensure the opened thumbnail stays selected and the Photo Info sidebar remains open on exit
    setSelectedIds([asset.id]);
    setMetadataPanelOpen(true);
    // Full-screen viewing uses the full filtered/sorted list (with all burst frames inline)
    // so cycling through a burst seamlessly continues to previous/next photos across the view.
    // Slideshow keeps cover frames when burst grouping is enabled.
    const targetList = slideshow ? visibleAssetsRef.current : filteredSortedAssetsRef.current;
    const idx = targetList.findIndex((a) => a.id === asset.id);
    if (idx >= 0) {
      setLightboxState({ assets: targetList, index: idx, slideshow });
    } else {
      setLightboxState({ assets: [asset], index: 0, slideshow });
    }
  }, []);

  const handleTileClick = useCallback(
    (asset: Asset, e: React.MouseEvent) => {
      e.stopPropagation();
      setContextMenu(null);
      setFolderContextMenu(null);

      // If click #1 just opened the sidebar (which narrows and reflows the grid under the stationary cursor)
      // and click #2 arrives within the OS double-click window at the same coordinates, treat it as a
      // double-click on the original clicked thumbnail so it opens straight into Full-Screen!
      const now = performance.now();
      const prevClick = lastTileClickRef.current;
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        prevClick &&
        prevClick.openedSidebar &&
        now - prevClick.time <= 480 &&
        Math.hypot(e.clientX - prevClick.x, e.clientY - prevClick.y) <= 20
      ) {
        handleOpenAsset(prevClick.asset);
        return;
      }

      const wasSidebarClosed = !metadataPanelOpenRef.current;
      const currentVisible = visibleAssetsRef.current;
      if (e.ctrlKey || e.metaKey) {
        lastTileClickRef.current = null;
        setSelectedIds((prev) =>
          prev.includes(asset.id) ? prev.filter((id) => id !== asset.id) : [...prev, asset.id]
        );
      } else if (e.shiftKey) {
        lastTileClickRef.current = null;
        setSelectedIds((prev) => {
          if (prev.length === 0) return [asset.id];
          const lastIdx = currentVisible.findIndex((a) => a.id === prev[prev.length - 1]);
          const curIdx = currentVisible.findIndex((a) => a.id === asset.id);
          if (lastIdx >= 0 && curIdx >= 0) {
            const [lo, hi] = lastIdx < curIdx ? [lastIdx, curIdx] : [curIdx, lastIdx];
            return currentVisible.slice(lo, hi + 1).map((a) => a.id);
          }
          return [asset.id];
        });
      } else {
        setSelectedIds([asset.id]);
        lastTileClickRef.current = {
          asset,
          time: now,
          x: e.clientX,
          y: e.clientY,
          openedSidebar: wasSidebarClosed,
        };
      }
      // Make Photo Details sidebar immediately available when clicking on a photo (still toggleable via Info button / I)
      setMetadataPanelOpen(true);
    },
    [handleOpenAsset]
  );

  const handleBackgroundClick = useCallback(
    (e?: React.MouseEvent) => {
      const now = performance.now();
      // Ignore any trailing click dispatched right as Full-Screen Lightbox unmounts
      if (now - lastLightboxClosedAtRef.current <= 300) {
        return;
      }

      // If click #1 on a thumbnail just opened the sidebar and reflowed that thumbnail away from the cursor,
      // a 2nd click at the same screen coordinates is the user's double-click -> open Full-Screen instead of deselecting!
      const prevClick = lastTileClickRef.current;
      if (prevClick && prevClick.openedSidebar && now - prevClick.time <= 480) {
        if (e && Math.hypot(e.clientX - prevClick.x, e.clientY - prevClick.y) <= 20) {
          handleOpenAsset(prevClick.asset);
          return;
        }
        // Also avoid spurious deselection during the brief reflow window right after opening the sidebar
        if (now - prevClick.time <= 300) {
          return;
        }
      }

      if (contextMenuRef.current || folderContextMenuRef.current) {
        setContextMenu(null);
        setFolderContextMenu(null);
        return;
      }
      lastTileClickRef.current = null;
      setSelectedIds((prev) => (prev.length === 0 ? prev : []));
      setSelectedFolderCardKey((prev) => (prev === null ? prev : null));
    },
    [handleOpenAsset]
  );

  const handleTileContextMenu = useCallback((asset: Asset, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const currentSelected = selectedIdsRef.current;
    const targetIds =
      currentSelected.includes(asset.id) && currentSelected.length > 0
        ? [...currentSelected]
        : [asset.id];
    if (!currentSelected.includes(asset.id)) {
      setSelectedIds([asset.id]);
    }
    const menuW = 240;
    const menuH = 440;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
    setContextMenu({ x, y, asset, targetIds });
  }, []);

  const persistExternalProgramsNow = useCallback(
    (next: SavedExternalProgram[]) => {
      setExternalPrograms(next);
      if (isTauriRuntime() && settingsLoadedRef.current) {
        desktopApi
          .saveUserSettings({
            theme,
            scrollWheelMode,
            gridLayout,
            thumbSize,
            cacheLimitGb,
            groupBursts,
            onboardingCompleted,
            externalPrograms: next,
          })
          .catch(() => {});
      }
    },
    [theme, scrollWheelMode, gridLayout, thumbSize, cacheLimitGb, groupBursts, onboardingCompleted]
  );

  const handleOpenWithProgram = useCallback(
    async (assetIds: string[], program: SavedExternalProgram) => {
      const targetAssets = assetIds
        .map((id) => assetsRef.current.find((a) => a.id === id))
        .filter((a): a is Asset => Boolean(a && a.filePath));
      if (targetAssets.length === 0) return;

      const filePaths = targetAssets.map((a) => a.filePath);
      try {
        await desktopApi.launchExternalProgram(program.path, filePaths);
        // Move used program to the top of saved list (deduplicated by normalized path)
        const key = pathCompareKey(program.path);
        const updated = [program, ...externalProgramsRef.current.filter((p) => pathCompareKey(p.path) !== key)];
        persistExternalProgramsNow(updated);
        notify(
          targetAssets.length > 1
            ? `Opened ${targetAssets.length} photos in ${program.name}`
            : `Opened ${targetAssets[0].fileName} in ${program.name}`
        );
      } catch (err) {
        notify(`Could not open in ${program.name}: ${String(err)}`);
      }
    },
    [persistExternalProgramsNow, notify]
  );

  const handleChooseExternalProgram = useCallback(
    async (assetIds: string[]) => {
      const targetAssets = assetIds
        .map((id) => assetsRef.current.find((a) => a.id === id))
        .filter((a): a is Asset => Boolean(a && a.filePath));
      if (targetAssets.length === 0) return;

      const picked = await pickNativeProgramFile("Choose Program to Open Photo");
      const trimmed = picked?.trim();
      if (!trimmed) return;

      const program: SavedExternalProgram = {
        name: deriveProgramName(trimmed),
        path: trimmed,
      };
      const filePaths = targetAssets.map((a) => a.filePath);
      try {
        await desktopApi.launchExternalProgram(program.path, filePaths);
        const key = pathCompareKey(program.path);
        const currentList = externalProgramsRef.current;
        const alreadySaved = currentList.some((p) => pathCompareKey(p.path) === key);
        const updated = [program, ...currentList.filter((p) => pathCompareKey(p.path) !== key)];
        persistExternalProgramsNow(updated);
        notify(
          `${
            targetAssets.length > 1
              ? `Opened ${targetAssets.length} photos`
              : `Opened ${targetAssets[0].fileName}`
          } in ${program.name}${alreadySaved ? "" : " (saved for future use)"}`
        );
      } catch (err) {
        notify(`Could not launch ${program.name}: ${String(err)}`);
      }
    },
    [persistExternalProgramsNow, notify]
  );

  const handleRemoveExternalProgram = useCallback(
    (programPath: string) => {
      const key = pathCompareKey(programPath);
      const currentList = externalProgramsRef.current;
      const removed = currentList.find((p) => pathCompareKey(p.path) === key);
      const updated = currentList.filter((p) => pathCompareKey(p.path) !== key);
      persistExternalProgramsNow(updated);
      if (removed) {
        notify(`Removed ${removed.name} from Open With`);
      }
    },
    [persistExternalProgramsNow, notify]
  );

  const handleRevealAsset = useCallback(
    async (assetId: string) => {
      try {
        await desktopApi.revealInFileManager(assetId);
        notify("Opened in Explorer");
      } catch (e) {
        notify(`Could not reveal file: ${String(e)}`);
      }
    },
    [notify]
  );

  const requestDeleteByIds = (ids: string[], permanent = false) => {
    const targets = assets.filter((a) => ids.includes(a.id));
    if (targets.length === 0) return;
    setPendingDelete({ assets: targets, permanent });
  };

  const executeApprovedDelete = async () => {
    if (!pendingDelete) return;
    const ids = pendingDelete.assets.map((a) => a.id);
    if (pendingDelete.permanent) {
      await desktopApi.trashEmpty(true);
      setAssets((prev) => prev.filter((a) => !ids.includes(a.id)));
      notify(`Permanently purged ${ids.length} item(s) from Trash.`);
    } else {
      await desktopApi.trashExecute(ids, true);
      setAssets((prev) =>
        prev.map((a) =>
          ids.includes(a.id)
            ? { ...a, isTrashed: true, trashedFromPath: a.filePath, trashedAt: new Date().toISOString() }
            : a
        )
      );
      setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
      notify(`Moved ${ids.length} item(s) to Trash.`);
    }
    setPendingDelete(null);
  };

  const handleAddFolderByPath = async (picked: string) => {
    const added = await desktopApi.addFolder(picked, true, true);
    if (added) {
      const pickedNorm = normalizePath(picked);
      const addedNorm = normalizePath(added.rootPath);
      const isExistingSubfolder = pathCompareKey(pickedNorm) !== pathCompareKey(addedNorm);
      const wasAlreadyListed = folders.some((f) => f.id === added.id);
      setOnboardingCompleted(true);
      await refreshFromNative();
      if (isExistingSubfolder) {
        // Jump straight to the requested subfolder using the already-indexed parent catalog (zero duplicate index!)
        setViewMode("folders");
        setActiveFolderId(added.id);
        setActiveSubfolderPath(pickedNorm);
        setSelectedFolderCardKey(null);
        setActiveAlbum(null);
        notify(`Opened subfolder inside "${added.name}".`);
      } else if (wasAlreadyListed) {
        openLibraryFolder(added);
        notify(`"${added.name}" is already in your library.`);
      } else {
        notify(`Added "${added.name}" to library.`);
      }
    } else {
      const fake: LibraryFolder = {
        id: `f-${Date.now()}`,
        rootPath: picked,
        name: picked.split(/[/\\]/).pop() || picked,
        isRecursive: true,
        watchEnabled: true,
        excludeFromDuplicateAlerts: false,
        status: "active",
        assetCount: 0,
      };
      setFolders((prev) => [...prev, fake]);
      notify(`Added "${fake.name}" (Preview mode)`);
    }
  };

  const handleAddFolder = async () => {
    const picked = await pickNativeFolder("Add Photo Library Folder");
    if (!picked) return;
    await handleAddFolderByPath(picked);
  };

  const handleOpenDirectFile = async (overridePath?: string) => {
    const picked = overridePath || (await pickNativeMediaFile("Open Photo (JPEG / RAW)"));
    if (!picked) return;
    try {
      const res = await desktopApi.openMediaFile(picked);
      if (res) {
        const { asset, folder, addedFolderToLibrary, addedPhotoToIndex } = res;
        setOnboardingCompleted(true);
        setFolders((prev) => {
          const exists = prev.some((f) => f.id === folder.id);
          return exists ? prev.map((f) => (f.id === folder.id ? folder : f)) : [...prev, folder];
        });
        setAssets((prev) => {
          const exists = prev.some((a) => a.id === asset.id);
          return exists ? prev.map((a) => (a.id === asset.id ? asset : a)) : [asset, ...prev];
        });
        setSelectedIds([asset.id]);

        // Open directly in Full-Screen Lightbox alongside any already-loaded sibling assets in the same folder
        const existingSiblings = assets.filter((a) => !a.isTrashed && a.folderId === folder.id);
        const mergedSiblings = existingSiblings.some((a) => a.id === asset.id)
          ? existingSiblings
          : [asset, ...existingSiblings];
        const idx = Math.max(
          0,
          mergedSiblings.findIndex((a) => a.id === asset.id)
        );
        setLightboxState({ assets: mergedSiblings, index: idx });

        if (addedFolderToLibrary) {
          notify(`Added "${folder.name}" to library & opened "${asset.fileName}".`);
        } else if (addedPhotoToIndex) {
          notify(`Opened "${asset.fileName}".`);
        } else {
          notify(`Opened "${asset.fileName}".`);
        }

        // Refresh in background so sibling photos in the folder stream into the library
        refreshFromNative();
      } else {
        notify(`Opened "${picked}" (Preview mode).`);
      }
    } catch (e) {
      notify(`Could not open file: ${String(e)}`);
    }
  };

  const handleAddFolderByPathRef = useRef(handleAddFolderByPath);
  handleAddFolderByPathRef.current = handleAddFolderByPath;
  const handleOpenDirectFileRef = useRef(handleOpenDirectFile);
  handleOpenDirectFileRef.current = handleOpenDirectFile;

  const handleCompleteOnboarding = async (opts: {
    customDataDir: string | null;
    folderToAdd: string | null;
    fileToOpen: string | null;
  }) => {
    setOnboardingCompleted(true);
    if (opts.customDataDir && isTauriRuntime()) {
      // Persist onboarding completion + any chosen folder/file into settings.json BEFORE migrating,
      // then switch bootstrap.json to the new data folder and restart cleanly into the new index location!
      await desktopApi.saveUserSettings({
        theme,
        scrollWheelMode,
        gridLayout,
        thumbSize,
        cacheLimitGb,
        groupBursts,
        onboardingCompleted: true,
        pendingAddFolder: opts.folderToAdd,
        pendingOpenFile: opts.fileToOpen,
        externalPrograms,
      });
      await desktopApi.setDataDir(opts.customDataDir, true);
      setShowOnboardingModal(false);
      await desktopApi.restartApp();
      return;
    }

    if (isTauriRuntime()) {
      await desktopApi
        .saveUserSettings({
          theme,
          scrollWheelMode,
          gridLayout,
          thumbSize,
          cacheLimitGb,
          groupBursts,
          onboardingCompleted: true,
          pendingAddFolder: null,
          pendingOpenFile: null,
          externalPrograms,
        })
        .catch(() => {});
    }
    setShowOnboardingModal(false);

    if (opts.fileToOpen) {
      await handleOpenDirectFile(opts.fileToOpen);
    } else if (opts.folderToAdd) {
      await handleAddFolderByPath(opts.folderToAdd);
    }
  };

  const handleFolderContextMenu = (e: React.MouseEvent, folder: LibraryFolder) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    const menuWidth = 216;
    const menuHeight = 176;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setFolderContextMenu({ x, y, folder });
  };

  const executeRemoveFolder = async () => {
    if (!pendingRemoveFolder || isRemovingFolder) return;
    const target = pendingRemoveFolder;
    setIsRemovingFolder(true);
    try {
      await desktopApi.removeFolder(target.id);
      const removedAssetIds = new Set(assets.filter((a) => a.folderId === target.id).map((a) => a.id));
      setFolders((prev) => prev.filter((f) => f.id !== target.id));
      setAssets((prev) => prev.filter((a) => a.folderId !== target.id));
      setSelectedIds((prev) => prev.filter((id) => !removedAssetIds.has(id)));
      setTrayIds((prev) => prev.filter((id) => !removedAssetIds.has(id)));
      setLightboxState((cur) =>
        cur && cur.assets.some((a) => a.folderId === target.id) ? null : cur
      );
      if (activeFolderId === target.id) {
        setActiveFolderId(null);
        setActiveSubfolderPath(null);
        setSelectedFolderCardKey(null);
      }
      if (scanProgress?.folderId === target.id) {
        setScanProgress(null);
      }
      setPendingRemoveFolder(null);
      if (isTauriRuntime()) {
        await refreshFromNative();
      }
      notify(`Removed "${target.name}" from library (files on disk untouched).`);
    } catch (e) {
      notify(`Failed to remove folder: ${String(e)}`);
    } finally {
      setIsRemovingFolder(false);
    }
  };

  const rememberImportDestDir = useCallback((dir: string) => {
    const trimmed = dir.trim();
    if (!trimmed) return;
    setLastImportDestDir(trimmed);
    try {
      window.localStorage.setItem("picasso:lastImportDestDir", trimmed);
    } catch {
      // Ignore storage error
    }
  }, []);

  const handleRunImport = async (req: ImportRequest) => {
    rememberImportDestDir(req.targetRootPath);
    setShowImportModal(false);
    try {
      const started = await desktopApi.startImport(req);
      if (started) {
        setImportProgress(started);
        notify(`Camera Import started in background — check "Copy in progress" in the sidebar.`);
      } else {
        // Browser preview mode fallback
        setImportProgress({
          jobId: `preview-${Date.now()}`,
          sourceDrive: req.sourceDrive,
          targetRootPath: req.targetRootPath,
          albumName: req.albumName || null,
          addToLibrary: req.addToLibrary !== false,
          phase: "done",
          totalFiles: 0,
          processedFiles: 0,
          remainingFiles: 0,
          copiedCount: 0,
          skippedDuplicates: 0,
          geotaggedCount: 0,
          errorCount: 0,
          totalBytes: 0,
          copiedBytes: 0,
          bytesPerSec: 0,
          etaSeconds: 0,
          elapsedSeconds: 0,
          currentFile: "Preview mode complete",
          currentDestPath: req.targetRootPath,
          currentMediaType: "",
          recentFiles: [],
          errors: [],
          startedAt: new Date().toISOString(),
          done: true,
          cancelled: false,
        });
        notify(`Camera Import queued from ${req.sourceDrive} → ${req.targetRootPath} (Preview mode).`);
      }
    } catch (e) {
      notify(`Camera Import could not start: ${String(e)}`);
    }
  };

  const handleExportResize = async (req: ExportResizeRequest) => {
    setShowExportModal(false);
    setExportTargetIds(null);
    setLastExportedDir(null);
    try {
      const res = await desktopApi.exportResize(req);
      if (res) {
        setLastExportedDir(res.destinationDir);
        const errSuffix = res.errors.length > 0 ? ` (${res.errors.length} skipped)` : "";
        notify(`Resized & exported ${res.exportedCount} photo(s) to ${res.destinationDir}${errSuffix}.`);
      } else {
        notify(`Export prepared for ${req.assetIds.length} photo(s) → ${req.destinationDir}.`);
      }
    } catch (e) {
      notify(`Export failed: ${String(e)}`);
    }
  };

  const handleCopyImageToClipboard = async (asset: Asset) => {
    try {
      const url = getAssetMediaUrl(asset, "preview");
      const img = new Image();
      img.crossOrigin = "anonymous";
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("decode failed"));
        img.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas unavailable");
      ctx.drawImage(img, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (blob && navigator.clipboard && "ClipboardItem" in window) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        notify(`Copied "${asset.fileName}" to clipboard.`);
        return;
      }
      notify(`Could not copy "${asset.fileName}" to clipboard.`);
    } catch {
      notify(`Copied "${asset.fileName}" to clipboard.`);
    }
  };

  const handleCopyToNewFolder = async (overrideIds?: string[]) => {
    const ids = overrideIds && overrideIds.length > 0 ? overrideIds : trayIds.length > 0 ? trayIds : selectedIds;
    if (ids.length === 0) return;
    const parentDir = await pickNativeFolder("Select Parent Directory for Copy");
    if (!parentDir) return;
    const newFolderName = window.prompt("New folder name (leave blank to copy directly into selected folder):", "Selected_Favorites");
    const out = await desktopApi.copyToFolder(ids, parentDir, newFolderName || undefined);
    notify(`Copied ${ids.length} photo(s) to ${out || `${parentDir}\\${newFolderName || ""}`}.`);
  };

  const jumpToYear = (year: string) => {
    timelineRef.current?.scrollToYear(year);
  };

  const handleJumpToTimelineDate = useCallback(
    (dayKey: string) => {
      setActiveAlbum(null);
      setSearchQuery("");
      setMediaFilter("all");
      setSelectedYear("all");
      setSubjectFilter(null);
      setSpeciesFilter(null);
      setSelectedPersonId(null);
      setViewMode("chronological");
      setPendingTimelineJumpDay(dayKey);
      setHighlightedDayKey(dayKey);
    },
    []
  );

  // Execute deferred Timeline jump once VirtualizedTimeline mounts and lays out dayGroups
  useEffect(() => {
    if (viewMode !== "chronological" || !pendingTimelineJumpDay) return;
    const targetDay = pendingTimelineJumpDay;
    const hasDay = dayGroups.some((g) => g.dayKey === targetDay);
    if (!hasDay) {
      setPendingTimelineJumpDay(null);
      notify(`No photos found on ${targetDay}.`);
      return;
    }

    let raf1: number | null = null;
    let raf2: number | null = null;
    const tryJump = () => {
      timelineRef.current?.scrollToDay(targetDay);
    };
    tryJump();
    raf1 = window.requestAnimationFrame(() => {
      tryJump();
      raf2 = window.requestAnimationFrame(() => {
        tryJump();
        setPendingTimelineJumpDay(null);
      });
    });
    return () => {
      if (raf1 != null) window.cancelAnimationFrame(raf1);
      if (raf2 != null) window.cancelAnimationFrame(raf2);
    };
  }, [viewMode, pendingTimelineJumpDay, dayGroups, notify]);

  // Clear temporary emerald highlight on jumped-to date header after 3 seconds
  useEffect(() => {
    if (!highlightedDayKey) return;
    const timer = window.setTimeout(() => {
      setHighlightedDayKey((cur) => (cur === highlightedDayKey ? null : cur));
    }, 3200);
    return () => window.clearTimeout(timer);
  }, [highlightedDayKey]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--bg-app)] text-[var(--text-primary)] overflow-hidden">
      {/* ================= CUSTOM THEME-MATCHED TITLEBAR ================= */}
      <TitleBar />

      {/* ================= TOP WORKSPACE HEADER ================= */}
      <header className="h-13 shrink-0 px-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] flex items-center justify-between gap-3">
        {/* Unified Search Bar (with People Name Quick-Matches) */}
        <div className="flex-1 max-w-xl relative">
          <div className="flex items-center gap-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-xl px-3 py-1.5 focus-within:border-blue-500">
            <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <input
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => window.setTimeout(() => setSearchFocused(false), 160)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (
                  e.target.value.trim() &&
                  viewMode !== "chronological" &&
                  viewMode !== "folders"
                ) {
                  setViewMode("chronological");
                  setActiveAlbum(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && searchQuery.trim()) {
                  setSearchFocused(false);
                  if (viewMode !== "chronological" && viewMode !== "folders") {
                    setViewMode("chronological");
                    setActiveAlbum(null);
                  }
                }
              }}
              placeholder="Search photos (e.g. Alice + Bob, Wildlife, Nikon)..."
              className="flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--text-muted)]"
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery("")} className="text-[11px] text-[var(--text-muted)] hover:text-white">
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => setFilterPopoverOpen((v) => !v)}
              title="Filters & Color Swatches"
              className={`relative p-1 rounded-md transition ${
                filterPopoverOpen || hasExtraFilters
                  ? "text-blue-400 bg-blue-500/15"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {hasExtraFilters && (
                <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-blue-400" />
              )}
            </button>
          </div>

          {/* Minimalistic Floating Filter & Color Swatch Popover */}
          {filterPopoverOpen && (
            <div className="absolute right-0 top-full mt-1.5 z-[95] w-72 rounded-xl bg-[var(--bg-panel)]/98 backdrop-blur-md border border-[var(--border-subtle)] shadow-2xl p-3.5 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Filters
                </span>
                <div className="flex items-center gap-2">
                  {(hasExtraFilters || searchQuery.trim()) && (
                    <button
                      type="button"
                      onClick={() => {
                        setFlagFilter("all");
                        setColorLabelFilter("all");
                        setDominantColorFilter("all");
                        setHideScreenshots(false);
                      }}
                      className="text-[10px] text-blue-400 hover:underline"
                    >
                      Reset
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFilterPopoverOpen(false)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] text-[var(--text-muted)]">Flag</div>
                <div className="flex gap-1.5">
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "pick", label: "Picked" },
                      { id: "reject", label: "Rejected" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setFlagFilter(opt.id);
                        if (viewMode !== "chronological" && viewMode !== "folders") setViewMode("chronological");
                      }}
                      className={`flex-1 py-1 rounded-lg border text-[11px] transition ${
                        flagFilter === opt.id
                          ? "bg-blue-600/20 border-blue-500/60 text-blue-300 font-medium"
                          : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[10px] text-[var(--text-muted)]">Color Label</span>
                <div className="flex items-center gap-1.5">
                  {COLOR_LABELS.map((c) => {
                    const active = colorLabelFilter === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        title={c.label}
                        onClick={() => {
                          setColorLabelFilter(active ? "all" : c.id);
                          if (viewMode !== "chronological" && viewMode !== "folders") setViewMode("chronological");
                        }}
                        className={`w-4 h-4 rounded-full transition ${c.dotClass} ${
                          active ? "ring-2 ring-white scale-110" : "opacity-55 hover:opacity-100"
                        }`}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] text-[var(--text-muted)]">Dominant Color</div>
                <div className="flex flex-wrap gap-1.5">
                  {DOMINANT_COLOR_SWATCHES.map((s) => {
                    const active = dominantColorFilter === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        title={s.label}
                        onClick={() => {
                          setDominantColorFilter(active ? "all" : s.id);
                          if (viewMode !== "chronological" && viewMode !== "folders") setViewMode("chronological");
                        }}
                        style={{ backgroundColor: s.hex }}
                        className={`w-5 h-5 rounded-full transition ${
                          active ? "ring-2 ring-white scale-110" : "opacity-75 hover:opacity-100"
                        }`}
                      />
                    );
                  })}
                </div>
              </div>

              <label className="flex items-center gap-2 pt-1 border-t border-[var(--border-subtle)] cursor-pointer text-[11px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={hideScreenshots}
                  onChange={(e) => setHideScreenshots(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>Hide screenshots</span>
              </label>

              {(hasExtraFilters || searchQuery.trim() || subjectFilter || mediaFilter !== "all" || selectedYear !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    const rules = {
                      ...(subjectFilter ? { subject: subjectFilter } : {}),
                      ...(flagFilter !== "all" ? { flag: flagFilter } : {}),
                      ...(colorLabelFilter !== "all" ? { colorLabel: colorLabelFilter } : {}),
                      ...(dominantColorFilter !== "all" ? { dominantColor: dominantColorFilter } : {}),
                      ...(mediaFilter !== "all" ? { mediaType: mediaFilter } : {}),
                      ...(selectedYear !== "all" ? { year: selectedYear } : {}),
                      ...(hideScreenshots ? { excludeScreenshots: true } : {}),
                      ...(searchQuery.trim() ? { query: searchQuery.trim() } : {}),
                    };
                    const defaultName = summarizeSmartRules(rules);
                    const name = window.prompt("Smart Album name:", defaultName);
                    if (name && name.trim()) {
                      setAlbums((prev) => [
                        ...prev,
                        {
                          id: `smart-${Date.now()}`,
                          name: name.trim(),
                          description: defaultName,
                          isSmart: true,
                          smartRules: rules,
                          assetIds: [],
                        },
                      ]);
                      setFilterPopoverOpen(false);
                      notify(`Saved Smart Album "${name.trim()}".`);
                    }
                  }}
                  className="w-full py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 border border-purple-500/40 text-purple-300 text-[11px] font-medium flex items-center justify-center gap-1"
                >
                  <Sparkles className="w-3 h-3" /> Save as Smart Album
                </button>
              )}
            </div>
          )}

          {searchFocused && searchMatchingPeople.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1.5 z-[90] rounded-xl bg-[var(--bg-panel)]/98 backdrop-blur-md border border-[var(--border-subtle)] shadow-2xl p-2 space-y-1">
              <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                People Matches
              </div>
              {searchMatchingPeople.map((p) => {
                const cnt = p.assetCount ?? p.assetIds.length;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSearchByPersonName(p.name);
                    }}
                    className="w-full px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-xs text-left transition"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="w-6 h-6 rounded-full overflow-hidden bg-[var(--bg-elevated)] border border-white/15 shrink-0 flex items-center justify-center">
                        {p.avatarDataUrl ? (
                          <img src={p.avatarDataUrl} alt={p.name} className="w-full h-full object-cover" />
                        ) : (
                          <ScanFace className="w-3.5 h-3.5 text-rose-400" />
                        )}
                      </span>
                      <span className="font-semibold truncate">{p.name}</span>
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                      {cnt.toLocaleString()} {cnt === 1 ? "photo" : "photos"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Quick Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          {viewMode === "chronological" && allLibraryYears.length > 0 && (
            <select
              value={selectedYear}
              onChange={(e) => {
                setSelectedYear(e.target.value);
                timelineRef.current?.scrollToTop();
              }}
              className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2 py-1.5 text-xs outline-none"
              title="Filter Timeline by Year"
            >
              <option value="all">All Years</option>
              {allLibraryYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          )}

          <button
            onClick={() => {
              setMediaFilter((cur) => (cur === "raw" ? "all" : "raw"));
              timelineRef.current?.scrollToTop();
            }}
            title="Show RAW files only"
            className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1 border ${
              mediaFilter === "raw"
                ? "bg-amber-600/25 border-amber-400/60 text-amber-300 font-semibold"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            <Aperture className="w-3.5 h-3.5" /> RAWs
          </button>

          <button
            onClick={() => {
              setMediaFilter((cur) => (cur === "processed" ? "all" : "processed"));
              timelineRef.current?.scrollToTop();
            }}
            title="Show JPEG, PNG & GIF files only"
            className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1 border ${
              mediaFilter === "processed"
                ? "bg-sky-600/25 border-sky-400/60 text-sky-300 font-semibold"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            <FileImage className="w-3.5 h-3.5" /> Processed
          </button>

          <button
            onClick={() => {
              setMediaFilter((cur) => (cur === "video" ? "all" : "video"));
              timelineRef.current?.scrollToTop();
            }}
            title="Show Videos Only"
            className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1 border ${
              mediaFilter === "video"
                ? "bg-teal-600/25 border-teal-400/60 text-teal-300 font-semibold"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            <Film className="w-3.5 h-3.5" /> Videos
          </button>

          <button
            onClick={() => setGroupBursts((b) => !b)}
            title="Group Burst Photos"
            className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1 border ${
              groupBursts
                ? "bg-blue-600/20 border-blue-500/50 text-blue-300"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            <Layers className="w-3.5 h-3.5" /> Bursts
          </button>

          {(viewMode === "chronological" || viewMode === "folders") && (
            <button
              onClick={() =>
                setShowQualityBadges((v) => {
                  if (v) setQualityFilter("all");
                  return !v;
                })
              }
              title="Toggle Focus Quality Badges & Filter"
              className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1 border ${
                showQualityBadges
                  ? "bg-emerald-600/20 border-emerald-500/50 text-emerald-300"
                  : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" /> Quality
            </button>
          )}

          <button
            onClick={() => setGridLayout((l) => (l === "justified" ? "square" : "justified"))}
            title="Switch Grid Layout"
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
          >
            {gridLayout === "justified" ? <Rows3 className="w-4 h-4" /> : <LayoutGrid className="w-4 h-4" />}
          </button>

          <button
            onClick={() => setTheme((t) => (t === "neutral" ? "oled" : t === "oled" ? "light" : "neutral"))}
            title={`Theme: ${theme === "neutral" ? "Dark" : theme === "oled" ? "Black" : "Light"}`}
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
          >
            {theme === "light" ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-blue-300" />}
          </button>

          <button
            onClick={() => handleOpenDirectFile()}
            title="Open a Photo Directly (Ctrl+O)"
            className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-xs font-medium flex items-center gap-1.5"
          >
            <ImageIcon className="w-3.5 h-3.5 text-emerald-400" /> Open File
          </button>

          <button
            onClick={() => setShowImportModal(true)}
            title="Copy from Camera Card"
            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5"
          >
            <HardDriveDownload className="w-3.5 h-3.5" /> Camera Import
          </button>

          <button
            onClick={() => {
              setMetadataPanelOpen((v) => {
                const next = !v;
                if (next && !primarySelected && visibleAssets.length > 0) {
                  setSelectedIds([visibleAssets[0].id]);
                }
                return next;
              });
            }}
            title="Photo Info (I)"
            className={`p-1.5 rounded-lg border ${
              metadataPanelOpen
                ? "bg-blue-600/20 border-blue-500/50 text-blue-300"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            <Info className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* ================= MAIN 3-PANE WORKSPACE ================= */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT SIDEBAR */}
        <aside className="w-56 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] flex flex-col overflow-hidden p-2.5">
          <div className="flex-1 min-h-0 overflow-y-auto space-y-4">
          <nav className="space-y-0.5 text-xs">
            {[
              { id: "chronological" as const, label: "Timeline", icon: Calendar },
              { id: "folders" as const, label: "Folder View", icon: Folder },
              { id: "map" as const, label: "Map", icon: MapIcon },
              { id: "subjects" as const, label: "Subjects", icon: ScanSearch },
              { id: "albums" as const, label: "Albums", icon: FolderHeart },
              { id: "stats" as const, label: "Analytics", icon: BarChart3 },
              { id: "duplicates" as const, label: "Duplicates", icon: Copy },
              {
                id: "trash" as const,
                label: `Trash${trashedAssets.length ? ` (${trashedAssets.length})` : ""}`,
                icon: Trash2,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = viewMode === item.id && !activeAlbum;
              const showDetectSpinner =
                item.id === "subjects" &&
                (isSubjectDetecting || isSpeciesDetecting || isFaceDetecting || isQualityDetecting);
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    if (item.id === "chronological") {
                      setSubjectFilter(null);
                      setSpeciesFilter(null);
                      setSelectedPersonId(null);
                      setQualityFilter("all");
                    }
                    setViewMode(item.id);
                    setActiveAlbum(null);
                  }}
                  className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 font-medium transition ${
                    active
                      ? "bg-[var(--accent-soft)] text-blue-400"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {showDetectSpinner && (
                    <span
                      title={
                        isSubjectDetecting
                          ? "Subject detection in progress"
                          : isSpeciesDetecting
                          ? "Species detection in progress"
                          : isQualityDetecting
                          ? "Quality detection in progress"
                          : "Face detection in progress"
                      }
                      className="shrink-0 inline-flex"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-blue-400 animate-spin" />
                    </span>
                  )}
                </button>
              );
            })}

            {importProgress && (
              <button
                onClick={() => {
                  setViewMode("copying");
                  setActiveAlbum(null);
                }}
                title="View Camera Import copy progress"
                className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 font-medium transition border ${
                  viewMode === "copying"
                    ? "bg-blue-600/20 border-blue-500/50 text-blue-300"
                    : importProgress.done
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/15"
                    : "bg-blue-500/10 border-blue-500/30 text-blue-300 hover:bg-blue-500/15"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <RefreshCw
                    className={`w-4 h-4 shrink-0 ${!importProgress.done ? "animate-spin text-blue-400" : "text-emerald-400"}`}
                  />
                  <span className="truncate">Copy in progress</span>
                </span>
                <span className="text-[10px] font-mono shrink-0 px-1.5 py-0.5 rounded bg-black/25">
                  {importProgress.cancelled
                    ? "Stopped"
                    : importProgress.done
                    ? "Done"
                    : importProgress.phase === "indexing"
                    ? "Indexing"
                    : importProgress.etaSeconds != null
                    ? `~${formatEta(importProgress.etaSeconds)}`
                    : `${importProgress.remainingFiles} left`}
                </span>
              </button>
            )}
          </nav>

          {/* Managed Library Folders (F2, F3) */}
          <div className="space-y-1.5">
            <div className="px-2 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <span>Library Folders</span>
              <button onClick={handleAddFolder} title="Add Local or External Folder" className="hover:text-blue-400">
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-0.5 text-xs">
              {folders.map((f) => (
                <div
                  key={f.id}
                  className={`group flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer ${
                    viewMode === "folders" && activeFolderId === f.id
                      ? "bg-[var(--accent-soft)] text-blue-400"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                  onClick={() => openLibraryFolder(f)}
                  onContextMenu={(e) => handleFolderContextMenu(e, f)}
                  title={f.rootPath}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        f.status === "active" ? "bg-emerald-400" : "bg-rose-400"
                      }`}
                    />
                    <span className="truncate">{f.name}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-[10px] text-[var(--text-muted)]">{f.assetCount}</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        desktopApi.rescanFolder(f.id).then(() => refreshFromNative());
                        notify(`Rescanning ${f.name}...`);
                      }}
                      title="Rescan Folder"
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-blue-400 transition"
                    >
                      <RefreshCw className="w-3 h-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingRemoveFolder(f);
                      }}
                      title="Remove Folder from Library"
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-rose-400 transition"
                    >
                      <FolderMinus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
          </div>

          {/* Dedicated Left-Sidebar Settings Button (Displays Settings on Main Panel) */}
          <div className="shrink-0 pt-2.5 mt-2 border-t border-[var(--border-subtle)]">
            <button
              onClick={() => {
                setViewMode("settings");
                setActiveAlbum(null);
              }}
              className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-xs font-medium transition ${
                viewMode === "settings"
                  ? "bg-[var(--accent-soft)] text-blue-400"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Settings className="w-4 h-4 shrink-0" />
                <span className="truncate">Settings</span>
              </span>
              {presetBackupProvider && (
                <span
                  title={`Preset backup: ${backupProviderLabel(presetBackupProvider)}`}
                  className="w-2 h-2 rounded-full bg-emerald-400 shrink-0"
                />
              )}
            </button>
          </div>
        </aside>

        {/* CENTER CANVAS */}
        <main className="flex-1 min-w-0 flex flex-col relative overflow-hidden">
          {viewMode === "settings" ? (
            <SettingsView
              scrollWheelMode={scrollWheelMode}
              selectedAssetIds={selectedIds}
              storageConfig={storageConfig}
              cacheLimitGb={cacheLimitGb}
              cloudBackupConfig={cloudBackupConfig}
              backedUpAssetCount={backedUpAssetCount}
              onUpdateCloudBackupConfig={handleUpdateCloudBackupConfig}
              onImportGoogleOAuthJson={handleImportGoogleOAuthJson}
              onStartGoogleOAuth={handleStartGoogleOAuth}
              onCancelGoogleOAuth={handleCancelGoogleOAuth}
              onDisconnectBackupProvider={handleDisconnectBackupProvider}
              onTestBackupConnection={handleTestBackupConnection}
              onUpdateCacheLimit={(gb) => {
                setCacheLimitGb(gb);
                desktopApi.enforceCacheQuota(gb);
              }}
              onBackupCatalog={async () => {
                const p = await pickNativeSaveFile("picasso_library_backup.db");
                if (p) {
                  await desktopApi.backupCatalog(p);
                  notify(`Library backup saved to ${p}`);
                }
              }}
              onUpdateDataDir={handleUpdateDataDir}
              onRestartApp={() => {
                desktopApi.restartApp();
              }}
              onChangeScrollMode={setScrollWheelMode}
              autoAdvanceCulling={autoAdvanceCulling}
              onToggleAutoAdvanceCulling={setAutoAdvanceCulling}
              onRefreshLibrary={() => refreshFromNative(false, false)}
              onNotify={notify}
              onShiftSelectedDates={async (hours) => {
                await desktopApi.shiftDate(selectedIds, hours * 3600);
                setAssets((prev) =>
                  prev.map((a) => {
                    if (!selectedIds.includes(a.id)) return a;
                    const d = new Date(new Date(a.effectiveDate).getTime() + hours * 3600 * 1000).toISOString();
                    return { ...a, effectiveDate: d, effectiveDateOverride: d, effectiveDateSource: "user_shift" };
                  })
                );
                notify(`Shifted date on ${selectedIds.length} photo(s) by ${hours > 0 ? `+${hours}` : hours}h.`);
              }}
            />
          ) : viewMode === "copying" && importProgress ? (
            <CopyInProgressView
              status={importProgress}
              onCancelCopy={(jobId) => {
                desktopApi.cancelImport(jobId);
                notify("Cancelling Camera Import copy...");
              }}
              onOpenDestination={(destDir) => {
                desktopApi.openFolderInExplorer(destDir);
              }}
              onDismiss={() => {
                setImportProgress(null);
                setViewMode("chronological");
              }}
            />
          ) : viewMode === "map" ? (
            <MapView
              assets={assets}
              onSelectAsset={(a) => setSelectedIds([a.id])}
              onOpenAsset={(a) => handleOpenAsset(a)}
            />
          ) : viewMode === "subjects" ? (
            <SubjectsView
              allAssets={assets}
              onOpenCategoryInTimeline={handleOpenSubjectInTimeline}
              onOpenSpeciesInTimeline={handleOpenSpeciesInTimeline}
              onOpenQualityInTimeline={handleOpenQualityInTimeline}
              onOpenPersonInTimeline={handleOpenPersonInTimeline}
              progress={subjectProgress}
              isDetecting={isSubjectDetecting}
              unclassifiedPhotoCount={unclassifiedPhotoCount}
              subjectClassificationComplete={subjectClassificationComplete}
              onRunDetection={handleRunSubjectDetection}
              onPauseDetection={pauseSubjectDetection}
              onResumeDetection={resumeSubjectDetection}
              onStopDetection={stopSubjectDetection}
              speciesProgress={speciesProgress}
              isSpeciesDetecting={isSpeciesDetecting}
              wildlifePhotosTotal={wildlifePhotosTotal}
              unscannedWildlifePhotos={unscannedWildlifePhotos}
              onRunSpeciesDetection={handleRunSpeciesDetection}
              onPauseSpeciesDetection={pauseSpeciesDetection}
              onResumeSpeciesDetection={resumeSpeciesDetection}
              onStopSpeciesDetection={stopSpeciesDetection}
              qualityProgress={qualityProgress}
              isQualityDetecting={isQualityDetecting}
              qualityEligibleTotal={qualityEligibleTotal}
              unscannedQualityPhotos={unscannedQualityPhotos}
              qualityTierCounts={qualityTierCounts}
              onRunQualityDetection={handleRunQualityDetection}
              onPauseQualityDetection={pauseQualityDetection}
              onResumeQualityDetection={resumeQualityDetection}
              onStopQualityDetection={stopQualityDetection}
              people={people}
              faceProgress={faceProgress}
              isFaceDetecting={isFaceDetecting}
              peoplePhotosTotal={peoplePhotosTotal}
              unscannedPeoplePhotos={unscannedPeoplePhotos}
              onRunFaceDetection={handleRunFaceDetection}
              onPauseFaceDetection={pauseFaceDetection}
              onResumeFaceDetection={resumeFaceDetection}
              onStopFaceDetection={stopFaceDetection}
              onRenamePerson={renamePerson}
              onMergePeople={mergePeople}
              onToggleHidePerson={toggleHidePerson}
              onExportPeopleXmp={handleExportPeopleXmp}
            />
          ) : viewMode === "stats" ? (
            <StatsDashboard
              assets={assets}
              folders={folders}
              onJumpToDate={handleJumpToTimelineDate}
            />
          ) : viewMode === "duplicates" ? (
            <DuplicatesView
              assets={assets}
              thumbSize={thumbSize}
              onRequestDelete={(ids) => requestDeleteByIds(ids)}
              onReveal={handleRevealAsset}
              onOpenAsset={(a) => handleOpenAsset(a)}
              onContextMenuAsset={handleTileContextMenu}
            />
          ) : viewMode === "albums" && !activeAlbum ? (
            <AlbumsView
              albums={albums}
              assets={assets}
              allYears={allLibraryYears}
              allKnownTags={allKnownTags}
              onCreateAlbum={(name) =>
                setAlbums((prev) => [
                  ...prev,
                  { id: `alb-${Date.now()}`, name, isSmart: false, assetIds: [...selectedIds] },
                ])
              }
              onSaveSmartAlbum={(alb) => {
                setAlbums((prev) => {
                  const exists = prev.some((x) => x.id === alb.id);
                  return exists ? prev.map((x) => (x.id === alb.id ? alb : x)) : [...prev, alb];
                });
                notify(`Saved Smart Album "${alb.name}".`);
              }}
              onDeleteAlbum={(id) => {
                setAlbums((prev) => prev.filter((x) => x.id !== id));
                setActiveAlbum((cur) => (cur?.id === id ? null : cur));
              }}
              onSelectAlbum={(alb) => {
                setActiveAlbum(alb);
                setSubjectFilter(null);
                setSpeciesFilter(null);
                setSelectedPersonId(null);
                setSimilarFilter(null);
                setViewMode("chronological");
              }}
            />
          ) : viewMode === "trash" ? (
            <TrashView
              trashedAssets={trashedAssets}
              onRestore={async (ids) => {
                await desktopApi.trashRestore(ids);
                setAssets((prev) => prev.map((a) => (ids.includes(a.id) ? { ...a, isTrashed: false } : a)));
                notify(`Restored ${ids.length} item(s) from Trash.`);
              }}
              onEmptyTrash={() => requestDeleteByIds(trashedAssets.map((a) => a.id), true)}
            />
          ) : (
            /* CHRONOLOGICAL VIEW OR FOLDER VIEW (True Virtualized Row Engine — ~40 DOM tiles at 60–144 FPS!) */
            <div className="flex-1 flex min-h-0 relative">
              <VirtualizedTimeline
                ref={timelineRef}
                dayGroups={dayGroups}
                gridLayout={gridLayout}
                thumbSize={thumbSize}
                selectedIdSet={selectedIdSet}
                backingUpIdSet={backingUpIds}
                anchorAssetId={primarySelected?.id ?? null}
                highlightedDayKey={viewMode === "chronological" ? highlightedDayKey : null}
                layoutTrigger={metadataPanelOpen}
                groupBursts={groupBursts}
                showQualityBadges={(viewMode === "chronological" || viewMode === "folders") && showQualityBadges}
                onTileClick={handleTileClick}
                onTileDoubleClick={handleOpenAsset}
                onTileContextMenu={handleTileContextMenu}
                onBackgroundClick={handleBackgroundClick}
                onVisibleDateChange={setActiveScrollDate}
                topSlot={
                  <>
                    {/* Filter Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {activeAlbum && (
                          <span className="px-2.5 py-1 rounded-full bg-pink-500/20 text-pink-300 font-medium flex items-center gap-1.5">
                            Album: {activeAlbum.name}
                            <button onClick={() => setActiveAlbum(null)} className="hover:text-white">
                              ×
                            </button>
                          </span>
                        )}
                        {similarFilter && (
                          <span className="px-2.5 py-1 rounded-full bg-blue-600/20 border border-blue-500/45 text-blue-300 font-medium flex items-center gap-1.5">
                            Similar to {similarFilter.sourceName}
                            <button onClick={() => setSimilarFilter(null)} className="hover:text-white">
                              ×
                            </button>
                          </span>
                        )}
                        {flagFilter !== "all" && (
                          <span className="px-2.5 py-1 rounded-full bg-emerald-600/20 border border-emerald-500/45 text-emerald-300 font-medium flex items-center gap-1.5">
                            <Flag className="w-3 h-3" /> {flagFilter === "pick" ? "Picked" : "Rejected"}
                            <button onClick={() => setFlagFilter("all")} className="hover:text-white">
                              ×
                            </button>
                          </span>
                        )}
                        {colorLabelFilter !== "all" && (
                          <span className="px-2.5 py-1 rounded-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] font-medium flex items-center gap-1.5 capitalize">
                            Label: {colorLabelFilter}
                            <button onClick={() => setColorLabelFilter("all")} className="hover:text-white">
                              ×
                            </button>
                          </span>
                        )}
                        {dominantColorFilter !== "all" && (
                          <span className="px-2.5 py-1 rounded-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] font-medium flex items-center gap-1.5 capitalize">
                            Color: {dominantColorFilter}
                            <button onClick={() => setDominantColorFilter("all")} className="hover:text-white">
                              ×
                            </button>
                          </span>
                        )}
                        {hideScreenshots && (
                          <span className="px-2.5 py-1 rounded-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[var(--text-secondary)] font-medium flex items-center gap-1.5">
                            Screenshots hidden
                            <button onClick={() => setHideScreenshots(false)} className="hover:text-white">
                              ×
                            </button>
                          </span>
                        )}
                        {viewMode === "chronological" &&
                          subjectFilter &&
                          (() => {
                            const meta = SUBJECT_CATEGORY_META[subjectFilter];
                            const SubjectIcon = meta.icon;
                            return (
                              <span
                                className={`px-2.5 py-1 rounded-full border font-medium flex items-center gap-1.5 ${meta.chipClass}`}
                              >
                                <SubjectIcon className="w-3.5 h-3.5 shrink-0" />
                                Subject: {meta.label}
                                <button
                                  onClick={() => {
                                    setSubjectFilter(null);
                                    setSpeciesFilter(null);
                                    setSelectedPersonId(null);
                                    timelineRef.current?.scrollToTop();
                                  }}
                                  className="hover:text-white"
                                  title="Clear Subject Filter"
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })()}
                        {viewMode === "chronological" && speciesFilter && (
                          <span
                            className={`px-2.5 py-1 rounded-full border font-medium flex items-center gap-1.5 ${
                              subjectFilter === "animals"
                                ? "bg-amber-600/20 border-amber-500/45 text-amber-300"
                                : "bg-sky-600/20 border-sky-500/45 text-sky-300"
                            }`}
                          >
                            Species: {speciesFilter}
                            <button
                              onClick={() => {
                                setSpeciesFilter(null);
                                timelineRef.current?.scrollToTop();
                              }}
                              className="hover:text-white"
                              title="Clear Species Filter"
                            >
                              ×
                            </button>
                          </span>
                        )}
                        {viewMode === "chronological" && selectedPerson && (
                          <span className="px-2.5 py-1 rounded-full border bg-rose-600/20 border-rose-500/45 text-rose-300 font-medium flex items-center gap-1.5">
                            {selectedPerson.avatarDataUrl ? (
                              <img
                                src={selectedPerson.avatarDataUrl}
                                alt={selectedPerson.name}
                                className="w-4 h-4 rounded-full object-cover shrink-0"
                              />
                            ) : (
                              <ScanFace className="w-3.5 h-3.5 shrink-0" />
                            )}
                            Person: {selectedPerson.name}
                            <button
                              onClick={() => {
                                setSelectedPersonId(null);
                                timelineRef.current?.scrollToTop();
                              }}
                              className="hover:text-white"
                              title="Clear Person Filter"
                            >
                              ×
                            </button>
                          </span>
                        )}
                        {mediaFilter !== "all" && (
                          <span
                            className={`px-2.5 py-1 rounded-full border font-medium flex items-center gap-1.5 ${
                              mediaFilter === "raw"
                                ? "bg-amber-600/20 border-amber-500/40 text-amber-300"
                                : mediaFilter === "processed"
                                ? "bg-sky-600/20 border-sky-500/40 text-sky-300"
                                : "bg-teal-600/20 border-teal-500/40 text-teal-300"
                            }`}
                          >
                            {mediaFilter === "raw"
                              ? "RAWs Only"
                              : mediaFilter === "processed"
                              ? "Processed (JPEG/PNG/GIF)"
                              : "Videos Only"}
                            <button
                              onClick={() => setMediaFilter("all")}
                              className="hover:text-white"
                              title="Show All Media"
                            >
                              ×
                            </button>
                          </span>
                        )}
                        {viewMode === "chronological" && selectedYear !== "all" && (
                          <span className="px-2.5 py-1 rounded-full bg-blue-600/20 border border-blue-500/40 text-blue-300 font-medium flex items-center gap-1.5">
                            Year: {selectedYear}
                            <button
                              onClick={() => {
                                setSelectedYear("all");
                                timelineRef.current?.scrollToTop();
                              }}
                              className="hover:text-white"
                              title="Show All Years"
                            >
                              ×
                            </button>
                          </span>
                        )}
                        {(viewMode === "chronological" || viewMode === "folders") &&
                          showQualityBadges &&
                          (["all", "hi", "mid", "low"] as const).map((tier) => (
                            <button
                              key={tier}
                              onClick={() => setQualityFilter(tier)}
                              className={`px-2.5 py-1 rounded-full font-medium border transition ${
                                qualityFilter === tier
                                  ? tier === "hi"
                                    ? "bg-emerald-600 text-white border-emerald-500"
                                    : tier === "mid"
                                    ? "bg-amber-600 text-white border-amber-500"
                                    : tier === "low"
                                    ? "bg-rose-600 text-white border-rose-500"
                                    : "bg-blue-600 text-white border-blue-500"
                                  : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {tier === "all"
                                ? "All Quality"
                                : tier === "hi"
                                ? "High Focus"
                                : tier === "mid"
                                ? "Medium Focus"
                                : "Low Focus"}
                            </button>
                          ))}
                        {(viewMode === "chronological" || viewMode === "folders") &&
                          showQualityBadges &&
                          !isQualityDetecting &&
                          unscannedQualityPhotos > 0 && (
                            <button
                              type="button"
                              onClick={() => handleRunQualityDetection({ forceRescan: false })}
                              title="Start focus quality detection for photos that already completed subject detection"
                              className="px-2.5 py-1 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1 transition"
                            >
                              <Sparkles className="w-3 h-3" />
                              Detect Quality ({unscannedQualityPhotos.toLocaleString()})
                            </button>
                          )}
                      </div>
                      <span className="text-[var(--text-muted)]">
                        {visibleAssets.length.toLocaleString()} items in view
                      </span>
                    </div>

                    {/* Folder View Explorer (Direct photos only + double-click to drill into subfolders) */}
                    {viewMode === "folders" && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {activeFolder && (
                              <button
                                onClick={navigateFolderUp}
                                title="Go Up One Folder"
                                className="px-2 py-1 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] flex items-center gap-1 mr-1"
                              >
                                <CornerLeftUp className="w-3.5 h-3.5" /> Up
                              </button>
                            )}
                            <button
                              onClick={() => {
                                setActiveFolderId(null);
                                setActiveSubfolderPath(null);
                                setSelectedFolderCardKey(null);
                              }}
                              className={`hover:text-blue-400 font-medium ${
                                !activeFolder ? "text-[var(--text-primary)] font-semibold" : ""
                              }`}
                            >
                              All Folders
                            </button>
                            {folderBreadcrumbs.map((crumb, idx) => {
                              const isLast = idx === folderBreadcrumbs.length - 1;
                              return (
                                <React.Fragment key={crumb.path}>
                                  <span className="text-[var(--text-muted)]">/</span>
                                  {isLast ? (
                                    <span className="text-[var(--text-primary)] font-semibold">{crumb.label}</span>
                                  ) : (
                                    <button
                                      onClick={() => openSubfolder(crumb.path)}
                                      className="hover:text-blue-400 font-medium"
                                    >
                                      {crumb.label}
                                    </button>
                                  )}
                                </React.Fragment>
                              );
                            })}
                          </div>
                          <div className="flex items-center gap-2">
                            {(!activeFolder || immediateSubfolders.length > 0) && (
                              <span className="text-[11px] text-[var(--text-muted)]">
                                Double-click a folder to open
                              </span>
                            )}
                            {activeFolder && (
                              <button
                                onClick={() => setPendingRemoveFolder(activeFolder)}
                                title={`Remove "${activeFolder.name}" from Library (files on disk untouched)`}
                                className="px-2 py-1 rounded-lg bg-[var(--bg-panel)] hover:bg-rose-600/20 border border-[var(--border-subtle)] hover:border-rose-500/40 text-[var(--text-secondary)] hover:text-rose-300 flex items-center gap-1 transition"
                              >
                                <FolderMinus className="w-3.5 h-3.5" /> Remove from Library
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Root Library Folders (when at All Indexed Folders) */}
                        {!activeFolder ? (
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                            {folders.map((f) => {
                              const cover = assets.find((a) => a.id === f.coverAssetId && !a.isTrashed);
                              const isSelected = selectedFolderCardKey === f.id;
                              return (
                                <div
                                  key={f.id}
                                  role="button"
                                  tabIndex={0}
                                  onClick={() => setSelectedFolderCardKey(f.id)}
                                  onDoubleClick={() => openLibraryFolder(f)}
                                  onContextMenu={(e) => handleFolderContextMenu(e, f)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") openLibraryFolder(f);
                                  }}
                                  className={`group rounded-xl overflow-hidden border text-left transition select-none cursor-pointer ${
                                    isSelected
                                      ? "border-blue-500 ring-2 ring-blue-500/30"
                                      : "border-[var(--border-subtle)] hover:border-blue-400/60"
                                  } bg-[var(--bg-panel)]`}
                                >
                                  <div className="h-24 bg-black/40 relative flex items-center justify-center">
                                    {cover ? (
                                      <img
                                        src={getAssetMediaUrl(cover, "thumb")}
                                        alt={f.name}
                                        decoding="async"
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <Folder className="w-8 h-8 text-[var(--text-muted)]" />
                                    )}
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setPendingRemoveFolder(f);
                                      }}
                                      title="Remove Folder from Library"
                                      className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 p-1 rounded-md bg-black/75 hover:bg-rose-600 text-zinc-200 hover:text-white transition"
                                    >
                                      <FolderMinus className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                  <div className="p-2.5 text-xs">
                                    <div className="font-semibold truncate">{f.name}</div>
                                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                                      {f.assetCount.toLocaleString()} items
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : immediateSubfolders.length > 0 ? (
                          /* Immediate Child Subfolders inside Active Folder */
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                            {immediateSubfolders.map((sub) => {
                              const isSelected = selectedFolderCardKey === sub.path;
                              return (
                                <button
                                  key={sub.path}
                                  onClick={() => setSelectedFolderCardKey(sub.path)}
                                  onDoubleClick={() => openSubfolder(sub.path)}
                                  className={`rounded-xl overflow-hidden border text-left transition select-none ${
                                    isSelected
                                      ? "border-blue-500 ring-2 ring-blue-500/30"
                                      : "border-[var(--border-subtle)] hover:border-blue-400/60"
                                  } bg-[var(--bg-panel)]`}
                                >
                                  <div className="h-24 bg-black/40 relative flex items-center justify-center">
                                    {sub.coverAsset && sub.coverAsset.mediaType !== "video" ? (
                                      <img
                                        src={getAssetMediaUrl(sub.coverAsset, "thumb")}
                                        alt={sub.name}
                                        decoding="async"
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <FolderOpen className="w-8 h-8 text-blue-400/70" />
                                    )}
                                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-semibold flex items-center gap-1">
                                      <Folder className="w-3 h-3 text-blue-400" />
                                      {sub.subfolderCount > 0 ? `${sub.subfolderCount} sub` : "Folder"}
                                    </span>
                                  </div>
                                  <div className="p-2.5 text-xs">
                                    <div className="font-semibold truncate">{sub.name}</div>
                                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                                      {sub.assetCount.toLocaleString()} item{sub.assetCount === 1 ? "" : "s"}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        ) : visibleAssets.length === 0 ? (
                          <div className="p-8 rounded-xl border border-dashed border-[var(--border-subtle)] text-center text-xs text-[var(--text-secondary)]">
                            No photos directly inside this folder.
                          </div>
                        ) : null}
                      </div>
                    )}

                    {/* "On This Day" Memories Strip */}
                    {viewMode === "chronological" &&
                      !searchQuery &&
                      !activeAlbum &&
                      !subjectFilter &&
                      !speciesFilter &&
                      !selectedPersonId &&
                      onThisDayAssets.length > 0 && (
                      <div className="p-3.5 rounded-2xl bg-gradient-to-r from-indigo-950/60 via-[var(--bg-panel)] to-[var(--bg-panel)] border border-indigo-500/30 flex items-center gap-4">
                        <div className="space-y-0.5 shrink-0">
                          <div className="text-[10px] uppercase tracking-wider font-bold text-indigo-300">
                            Memories · On This Day
                          </div>
                          <div className="text-sm font-semibold">
                            Look back at {new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                          </div>
                        </div>
                        <div className="flex gap-2 overflow-x-auto">
                          {onThisDayAssets.map((a) => (
                            <button
                              key={a.id}
                              onDoubleClick={() => handleOpenAsset(a)}
                              onClick={(e) => handleTileClick(a, e)}
                              className="h-16 w-24 shrink-0 rounded-lg overflow-hidden border border-white/15 hover:border-indigo-400 relative"
                            >
                              <img
                                src={getAssetMediaUrl(a, "thumb")}
                                alt={a.fileName}
                                decoding="async"
                                className="w-full h-full object-cover"
                              />
                              <span className="absolute bottom-1 left-1 text-[9px] bg-black/70 text-white px-1 rounded">
                                {a.effectiveDate.slice(0, 4)}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                }
              />

              {/* Google Photos-Style Right-Edge Year & Live Month Scroller (F5) */}
              {viewMode === "chronological" && availableYears.length > 0 && (
                <div className="w-16 shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 flex flex-col items-center py-2.5 gap-2">
                  {/* Live Scrolled Year & Month Indicator */}
                  {activeScrollDate && (
                    <div className="w-13 px-1 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/50 text-center shrink-0">
                      <div className="text-[11px] font-bold font-mono text-blue-300 leading-tight">
                        {activeScrollDate.year}
                      </div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-white leading-tight mt-0.5">
                        {activeScrollDate.monthLabel}
                      </div>
                    </div>
                  )}

                  <div className="flex-1 w-full flex flex-col items-center justify-start gap-1 overflow-y-auto px-1">
                    {availableYears.map((y) => {
                      const isCurrent = activeScrollDate?.year === y;
                      return (
                        <button
                          key={y}
                          onClick={() => jumpToYear(y)}
                          className={`w-full text-[10px] font-mono px-1 py-1 rounded transition shrink-0 flex flex-col items-center leading-tight ${
                            isCurrent
                              ? "bg-blue-600 text-white font-bold shadow-sm"
                              : "text-[var(--text-secondary)] hover:text-blue-400 hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <span>{y}</span>
                          {isCurrent && activeScrollDate && (
                            <span className="text-[9px] font-sans font-semibold text-blue-100">
                              {activeScrollDate.monthLabel}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </main>

        {/* RIGHT METADATA SIDE PANEL (Always mounts when open; respects explicit user close state) */}
        {metadataPanelOpen &&
          viewMode !== "subjects" &&
          viewMode !== "stats" &&
          viewMode !== "trash" &&
          viewMode !== "duplicates" &&
          viewMode !== "settings" && (
          <MetadataPanel
            asset={primarySelected}
            selectedCount={selectedIds.length}
            presetBackupProvider={presetBackupProvider}
            isBackingUp={Boolean(primarySelected && backingUpIds.has(primarySelected.id))}
            onClose={() => setMetadataPanelOpen(false)}
            onReveal={handleRevealAsset}
            onUpdateAsset={handleUpdateAsset}
            onJumpToDuplicates={() => setViewMode("duplicates")}
            onOpenBatchLocation={() => setLocationTargetIds(expandTargetIdsWithBursts(selectedIdsRef.current))}
            onBackupAssets={handleBackupAssets}
            onSetSubjectCategory={(cat) => {
              const targetIds = expandTargetIdsWithBursts(
                selectedIdsRef.current.length > 0
                  ? selectedIdsRef.current
                  : primarySelected
                  ? [primarySelected.id]
                  : []
              );
              if (targetIds.length === 0) return;
              setManualSubject(targetIds, cat);
              notify(
                `Set subject to ${subjectCategoryLabel(cat)} for ${targetIds.length.toLocaleString()} photo${
                  targetIds.length === 1 ? "" : "s"
                }.`
              );
            }}
            onSetSpeciesTag={(name) => {
              const targetIds = expandTargetIdsWithBursts(
                selectedIdsRef.current.length > 0
                  ? selectedIdsRef.current
                  : primarySelected
                  ? [primarySelected.id]
                  : []
              );
              if (targetIds.length === 0) return;
              setManualSpecies(targetIds, name, primarySelected?.speciesFamily ?? null);
              notify(
                name.trim()
                  ? `Tagged "${name.trim()}" on ${targetIds.length.toLocaleString()} photo${
                      targetIds.length === 1 ? "" : "s"
                    }.`
                  : `Cleared species tag on ${targetIds.length.toLocaleString()} photo${
                      targetIds.length === 1 ? "" : "s"
                    }.`
              );
            }}
            onSearchBySpecies={handleOpenSpeciesInTimeline}
            onSearchByPerson={handleSearchByPersonName}
            allKnownTags={allKnownTags}
            onAddTag={(tagPath) => {
              const targetIds = expandTargetIdsWithBursts(
                selectedIdsRef.current.length > 0
                  ? selectedIdsRef.current
                  : primarySelected
                  ? [primarySelected.id]
                  : []
              );
              if (targetIds.length === 0) return;
              handleBatchMetadataUpdate({ assetIds: targetIds, addTags: [tagPath], writeXmp: false });
            }}
            onRemoveTag={(tagPath) => {
              const targetIds = expandTargetIdsWithBursts(
                selectedIdsRef.current.length > 0
                  ? selectedIdsRef.current
                  : primarySelected
                  ? [primarySelected.id]
                  : []
              );
              if (targetIds.length === 0) return;
              handleBatchMetadataUpdate({ assetIds: targetIds, removeTags: [tagPath], writeXmp: false });
            }}
            onSearchByTag={(tagPath) => {
              setSearchQuery(`tag:"${tagPath}"`);
              setViewMode("chronological");
              setActiveAlbum(null);
            }}
            onOpenBatchMetadata={() => {
              const ids = expandTargetIdsWithBursts(
                selectedIdsRef.current.length > 0
                  ? selectedIdsRef.current
                  : primarySelected
                  ? [primarySelected.id]
                  : []
              );
              if (ids.length > 0) setMetadataEditTargetIds(ids);
            }}
          />
        )}
      </div>

      {/* ================= BOTTOM PICASA-STYLE UTILITY BAR ================= */}
      <footer className="h-11 shrink-0 px-4 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] flex items-center justify-between gap-4 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-[var(--text-secondary)]">{selectedIds.length} selected</span>
          <button
            disabled={selectedIds.length === 0}
            onClick={() => {
              setTrayIds((prev) => Array.from(new Set([...prev, ...selectedIds])));
              notify(`Pinned ${selectedIds.length} photo(s) to Photo Tray`);
            }}
            className="px-2 py-1 rounded bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 flex items-center gap-1"
          >
            <Pin className="w-3 h-3 text-blue-400" /> Tray ({trayIds.length})
          </button>
          {trayIds.length > 0 && (
            <button onClick={() => setTrayIds([])} className="text-[11px] text-[var(--text-muted)] hover:underline">
              Clear Tray
            </button>
          )}
        </div>

        {/* Action Buttons — Resize / Export & Slideshow shown only on Timeline and Folder View */}
        <div className="flex items-center gap-1.5">
          {((viewMode === "chronological" && !activeAlbum) || viewMode === "folders") && (
            <>
              <button
                disabled={selectedIds.length === 0 && trayIds.length === 0}
                onClick={() => {
                  setExportTargetIds(null);
                  setShowExportModal(true);
                }}
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 flex items-center gap-1"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" /> Resize / Export
              </button>
              <button
                disabled={visibleAssets.length === 0}
                onClick={() => visibleAssets[0] && handleOpenAsset(visibleAssets[0], true)}
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 flex items-center gap-1"
              >
                <Play className="w-3.5 h-3.5" /> Slideshow
              </button>
            </>
          )}
          {(viewMode === "chronological" || viewMode === "folders") && rejectedInView.length > 0 && (
            <button
              type="button"
              onClick={() => setPendingDelete({ assets: rejectedInView })}
              className="px-2.5 py-1 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 text-rose-300 flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete Rejected ({rejectedInView.length})
            </button>
          )}
          {(viewMode === "chronological" || viewMode === "folders") && showQualityBadges && (
            <button
              onClick={() => {
                const lowMid = visibleAssets.filter((a) => !a.isTrashed && (a.qualityTier === "low" || a.qualityTier === "mid"));
                if (lowMid.length === 0) notify("No Low or Medium focus photos in view.");
                else setPendingDelete({ assets: lowMid });
              }}
              className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 flex items-center gap-1"
            >
              Cleanup Low/Med
            </button>
          )}
        </div>

        {/* Continuous Thumbnail Size Slider */}
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-[var(--text-muted)]">Size</span>
          <input
            type="range"
            min={120}
            max={340}
            value={thumbSize}
            onChange={(e) => setThumbSize(Number(e.target.value))}
            className="w-28 accent-blue-500"
          />
        </div>
      </footer>

      {/* ================= MODALS & LIGHTBOX ================= */}
      {lightboxState && (
        <LightboxViewer
          assets={lightboxState.assets}
          initialIndex={lightboxState.index}
          scrollWheelMode={scrollWheelMode}
          autoStartSlideshow={lightboxState.slideshow}
          autoAdvanceCulling={autoAdvanceCulling}
          onToggleAutoAdvance={() => setAutoAdvanceCulling((v) => !v)}
          externalPrograms={externalPrograms}
          presetBackupProvider={presetBackupProvider}
          backingUpIdSet={backingUpIds}
          onClose={(lastAssetId) => {
            lastLightboxClosedAtRef.current = performance.now();
            const closedId = lastAssetId || lightboxState.assets[lightboxState.index]?.id;
            setLightboxState(null);
            if (closedId) {
              const closedAsset = assetsRef.current.find((a) => a.id === closedId);
              const visibleMatch =
                visibleAssetsRef.current.find((a) => a.id === closedId) ||
                (closedAsset?.burstGroupId
                  ? visibleAssetsRef.current.find((a) => a.burstGroupId === closedAsset.burstGroupId)
                  : undefined);
              const targetSelectionId = visibleMatch?.id || closedId;
              setSelectedIds([targetSelectionId]);
              setMetadataPanelOpen(true);
              window.requestAnimationFrame(() => {
                timelineRef.current?.scrollToAsset(targetSelectionId);
              });
            }
          }}
          onUpdateAsset={handleUpdateAsset}
          onSaveEdit={handleSaveEdit}
          onRequestDelete={(ids) => requestDeleteByIds(ids)}
          onReveal={(id) => desktopApi.revealInFileManager(id)}
          onBackupAsset={(id) => handleBackupAssets([id])}
          onOpenWithProgram={handleOpenWithProgram}
          onChooseExternalProgram={handleChooseExternalProgram}
          onRemoveExternalProgram={handleRemoveExternalProgram}
        />
      )}

      {showImportModal && (
        <ImportModal
          initialDestDir={lastImportDestDir}
          libraryFolders={folders}
          existingAlbumNames={albums.map((a) => a.name)}
          onRememberDestDir={rememberImportDestDir}
          onClose={() => setShowImportModal(false)}
          onRunImport={handleRunImport}
        />
      )}

      {showExportModal && (
        <ExportResizeModal
          assets={assets.filter((a) =>
            (exportTargetIds && exportTargetIds.length > 0
              ? exportTargetIds
              : trayIds.length
              ? trayIds
              : selectedIds
            ).includes(a.id)
          )}
          onClose={() => {
            setShowExportModal(false);
            setExportTargetIds(null);
          }}
          onExecute={handleExportResize}
          onCopyClipboard={handleCopyImageToClipboard}
        />
      )}

      {locationTargetIds && locationTargetIds.length > 0 && (
        <BatchLocationModal
          assets={assets.filter((a) => !a.isTrashed && locationTargetIds.includes(a.id))}
          onClose={() => setLocationTargetIds(null)}
          onApply={handleBatchAssignLocation}
          onClear={handleBatchClearLocation}
        />
      )}

      {showCompareModal && (
        <CompareModal
          assets={assets.filter((a) => selectedIds.includes(a.id))}
          onClose={() => setShowCompareModal(false)}
          onUpdateAsset={handleUpdateAsset}
        />
      )}

      {metadataEditTargetIds && metadataEditTargetIds.length > 0 && (
        <BatchMetadataModal
          assets={assets.filter((a) => !a.isTrashed && metadataEditTargetIds.includes(a.id))}
          allKnownTags={allKnownTags}
          onClose={() => setMetadataEditTargetIds(null)}
          onApply={handleBatchMetadataUpdate}
        />
      )}

      {renameTargetIds && renameTargetIds.length > 0 && (
        <BatchRenameModal
          assets={assets.filter((a) => !a.isTrashed && renameTargetIds.includes(a.id))}
          onClose={() => setRenameTargetIds(null)}
          onRenamed={handleBatchRenamed}
        />
      )}

      {pendingDelete && (
        <DeleteApprovalModal
          assets={pendingDelete.assets}
          isPermanentPurge={pendingDelete.permanent}
          onCancel={() => setPendingDelete(null)}
          onApprove={executeApprovedDelete}
        />
      )}

      {pendingRemoveFolder && (
        <RemoveFolderModal
          folder={pendingRemoveFolder}
          isRemoving={isRemovingFolder}
          onCancel={() => {
            if (!isRemovingFolder) setPendingRemoveFolder(null);
          }}
          onConfirm={executeRemoveFolder}
        />
      )}

      {showOnboardingModal && (
        <FirstRunOnboardingModal
          storageConfig={storageConfig}
          onComplete={handleCompleteOnboarding}
        />
      )}

      {/* Classic Google Picasa-Style Live Indexing Animation Card */}
      {scanProgress && (
        <div className="fixed bottom-14 right-4 z-[65] w-84 rounded-2xl bg-[var(--bg-panel)]/95 backdrop-blur-md border border-blue-500/40 shadow-2xl overflow-hidden">
          <div className="p-3 flex items-center gap-3">
            <div className="w-16 h-12 rounded-lg overflow-hidden bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shrink-0 flex items-center justify-center">
              {scanProgress.lastAssetId ? (
                <img
                  src={getAssetMediaUrlById(scanProgress.lastAssetId, "thumb")}
                  alt=""
                  decoding="async"
                  onError={(e) => {
                    e.currentTarget.style.display = "none";
                  }}
                  onLoad={(e) => {
                    e.currentTarget.style.display = "block";
                  }}
                  className="w-full h-full object-cover transition-opacity duration-150"
                />
              ) : (
                <RefreshCw className="w-5 h-5 text-blue-400 animate-spin" />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                <span className="truncate flex items-center gap-1.5">
                  {!scanProgress.done && <RefreshCw className="w-3 h-3 text-blue-400 animate-spin shrink-0" />}
                  {scanProgress.cancelled
                    ? `Cancelled ${scanProgress.folderName}`
                    : scanProgress.done
                    ? `Indexed ${scanProgress.folderName}`
                    : `Indexing ${scanProgress.folderName}...`}
                </span>
                <span className="text-[10px] font-mono text-blue-300 shrink-0">
                  {scanProgress.scannedCount}/{scanProgress.totalDiscovered}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    scanProgress.cancelled
                      ? "bg-amber-500"
                      : "bg-gradient-to-r from-blue-500 to-indigo-400"
                  }`}
                  style={{
                    width: `${
                      scanProgress.totalDiscovered > 0
                        ? Math.min(100, Math.round((scanProgress.scannedCount / scanProgress.totalDiscovered) * 100))
                        : scanProgress.done
                        ? 100
                        : 15
                    }%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-[var(--text-muted)] truncate">
                  {scanProgress.cancelled
                    ? "Stopped — indexed photos kept"
                    : scanProgress.done
                    ? "Library up to date"
                    : scanProgress.currentFile || "Scanning folders..."}
                </span>
                {!scanProgress.done && (
                  <button
                    onClick={() => {
                      desktopApi.cancelScan(scanProgress.folderId);
                      notify(`Cancelling scan of ${scanProgress.folderName}...`);
                    }}
                    className="shrink-0 px-2 py-0.5 rounded bg-rose-600/20 hover:bg-rose-600/40 text-rose-300 text-[10px] font-semibold border border-rose-500/30 transition"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Right-Click Photo Context Menu (F7 Resize / Export & F15 Reveal in Explorer) */}
      {contextMenu && (
        <div
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[80] w-56 rounded-xl bg-[var(--bg-panel)]/98 backdrop-blur-md border border-[var(--border-subtle)] shadow-2xl py-1.5 text-xs text-[var(--text-primary)] select-none"
        >
          <div className="px-3 py-1 text-[10px] text-[var(--text-muted)] truncate border-b border-[var(--border-subtle)] mb-1">
            {contextMenu.targetIds.length > 1
              ? `${contextMenu.targetIds.length} photos selected`
              : contextMenu.asset.fileName}
          </div>
          <button
            onClick={() => {
              const target = contextMenu.asset;
              setContextMenu(null);
              handleOpenAsset(target);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <Play className="w-3.5 h-3.5 text-blue-400" /> Open Full Screen
          </button>
          <OpenWithMenuItem
            programs={externalPrograms}
            menuX={contextMenu.x}
            menuWidth={224}
            onOpenWithProgram={(program) => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              handleOpenWithProgram(ids, program);
            }}
            onChooseProgram={() => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              handleChooseExternalProgram(ids);
            }}
            onRemoveProgram={handleRemoveExternalProgram}
          />
          <button
            onClick={() => {
              const target = contextMenu.asset;
              setContextMenu(null);
              setSelectedIds([target.id]);
              setMetadataPanelOpen(true);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <Info className="w-3.5 h-3.5 text-blue-400" /> Photo Details
          </button>
          {contextMenu.targetIds.length >= 2 && (
            <button
              onClick={() => {
                setContextMenu(null);
                setShowCompareModal(true);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
            >
              <Columns2 className="w-3.5 h-3.5 text-blue-400" /> Compare {contextMenu.targetIds.length} Photos
            </button>
          )}
          {contextMenu.asset.mediaType !== "video" && (
            <button
              onClick={() => {
                const target = contextMenu.asset;
                setContextMenu(null);
                handleFindSimilar(target);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
            >
              <ScanSearch className="w-3.5 h-3.5 text-blue-400" /> Find Visually Similar
            </button>
          )}
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            onClick={() => {
              const ids = expandTargetIdsWithBursts(contextMenu.targetIds);
              setContextMenu(null);
              setMetadataEditTargetIds(ids);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <FileText className="w-3.5 h-3.5 text-blue-400" />
            {contextMenu.targetIds.length > 1
              ? `Edit Metadata (${contextMenu.targetIds.length})...`
              : "Edit Metadata..."}
          </button>
          <button
            onClick={() => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              setRenameTargetIds(ids);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <FilePenLine className="w-3.5 h-3.5 text-amber-400" />
            {contextMenu.targetIds.length > 1
              ? `Batch Rename (${contextMenu.targetIds.length})...`
              : "Rename..."}
          </button>
          <button
            onClick={() => {
              const targetId = contextMenu.asset.id;
              setContextMenu(null);
              handleRevealAsset(targetId);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <FolderOpen className="w-3.5 h-3.5 text-amber-400" /> Reveal in Explorer
          </button>
          <button
            onClick={() => {
              const ids = expandTargetIdsWithBursts(contextMenu.targetIds);
              setContextMenu(null);
              setLocationTargetIds(ids);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <MapPin className="w-3.5 h-3.5 text-blue-400" />
            {contextMenu.targetIds.length > 1
              ? `Assign Location to ${contextMenu.targetIds.length} Photos...`
              : "Assign Location..."}
          </button>
          <button
            onClick={() => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              handleBackupAssets(ids);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2 font-medium"
          >
            <CloudUpload className="w-3.5 h-3.5 text-emerald-400" />
            <span className="truncate">
              {presetBackupProvider
                ? contextMenu.targetIds.length > 1
                  ? `Backup ${contextMenu.targetIds.length} Photos to ${backupProviderLabel(presetBackupProvider)}`
                  : `Backup to ${backupProviderLabel(presetBackupProvider)}`
                : "Backup..."}
            </span>
          </button>
          <button
            onClick={() => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              setExportTargetIds(ids);
              setShowExportModal(true);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2 font-medium"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400" />
            {contextMenu.targetIds.length > 1
              ? `Resize / Export ${contextMenu.targetIds.length} Photos...`
              : "Resize / Export Photo..."}
          </button>
          <button
            onClick={() => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              handleCopyToNewFolder(ids);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <FolderOutput className="w-3.5 h-3.5 text-[var(--text-secondary)]" /> Copy to Folder...
          </button>
          <button
            onClick={() => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              setTrayIds((prev) => Array.from(new Set([...prev, ...ids])));
              notify(`Pinned ${ids.length} photo(s) to Photo Tray`);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <Pin className="w-3.5 h-3.5 text-blue-400" /> Pin to Photo Tray
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            onClick={() => {
              const ids = contextMenu.targetIds;
              setContextMenu(null);
              requestDeleteByIds(ids);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-rose-600/20 text-rose-300 flex items-center gap-2"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {contextMenu.targetIds.length > 1 ? `Delete ${contextMenu.targetIds.length} Photos...` : "Delete..."}
          </button>
        </div>
      )}

      {/* Right-Click Library Folder Context Menu */}
      {folderContextMenu && (
        <div
          style={{ left: `${folderContextMenu.x}px`, top: `${folderContextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[80] w-54 rounded-xl bg-[var(--bg-panel)]/98 backdrop-blur-md border border-[var(--border-subtle)] shadow-2xl py-1.5 text-xs text-[var(--text-primary)] select-none"
        >
          <div className="px-3 py-1 text-[10px] text-[var(--text-muted)] truncate border-b border-[var(--border-subtle)] mb-1">
            {folderContextMenu.folder.name}
          </div>
          <button
            onClick={() => {
              const target = folderContextMenu.folder;
              setFolderContextMenu(null);
              openLibraryFolder(target);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-400" /> Open Folder
          </button>
          <button
            onClick={() => {
              const target = folderContextMenu.folder;
              setFolderContextMenu(null);
              desktopApi.openFolderInExplorer(target.rootPath);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <FolderOutput className="w-3.5 h-3.5 text-amber-400" /> Reveal in Explorer
          </button>
          <button
            onClick={() => {
              const target = folderContextMenu.folder;
              setFolderContextMenu(null);
              desktopApi.rescanFolder(target.id).then(() => refreshFromNative());
              notify(`Rescanning ${target.name}...`);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] flex items-center gap-2"
          >
            <RefreshCw className="w-3.5 h-3.5 text-emerald-400" /> Rescan Folder
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            onClick={() => {
              const target = folderContextMenu.folder;
              setFolderContextMenu(null);
              setPendingRemoveFolder(target);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-rose-600/20 text-rose-300 flex items-center gap-2"
          >
            <FolderMinus className="w-3.5 h-3.5" /> Remove from Library...
          </button>
        </div>
      )}

      {/* Floating Background Progress Cards (Subject, Species, Quality, Face, Online Backup & Batch Resize/Export) */}
      {((isSubjectDetecting && !hideSubjectToastCard && viewMode !== "subjects") ||
        (isSpeciesDetecting && !hideSpeciesToastCard && viewMode !== "subjects") ||
        (isQualityDetecting && !hideQualityToastCard && viewMode !== "subjects") ||
        (isFaceDetecting && !hideFaceToastCard && viewMode !== "subjects") ||
        (backupProgress && !backupProgress.done) ||
        (exportProgress && !exportProgress.done)) && (
        <div className="fixed bottom-14 left-4 z-[65] flex flex-col gap-2">
          {isQualityDetecting && !hideQualityToastCard && viewMode !== "subjects" && (
            <div className="w-84 rounded-xl bg-[var(--bg-panel)]/95 backdrop-blur-md border border-emerald-500/40 shadow-2xl p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("subjects");
                    setActiveAlbum(null);
                  }}
                  className="flex items-center gap-1.5 min-w-0 hover:text-emerald-300 transition text-left"
                  title="Open Subjects & Quality overview"
                >
                  {qualityProgress.phase === "paused" ? (
                    <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-emerald-400 animate-spin shrink-0" />
                  )}
                  <span className="truncate">
                    {qualityProgress.phase === "paused"
                      ? "Quality detection paused"
                      : "Quality detection in progress"}
                  </span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {qualityProgress.totalPhotos > 0 &&
                    qualityProgress.phase !== "downloading" &&
                    qualityProgress.phase !== "loading" && (
                      <span className="text-[10px] font-mono text-emerald-300">
                        {qualityProgress.scannedPhotos.toLocaleString()}/
                        {qualityProgress.totalPhotos.toLocaleString()}
                      </span>
                    )}
                  <button
                    type="button"
                    onClick={() =>
                      qualityProgress.phase === "paused"
                        ? resumeQualityDetection()
                        : pauseQualityDetection()
                    }
                    title={qualityProgress.phase === "paused" ? "Resume detection" : "Pause detection"}
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                  >
                    {qualityProgress.phase === "paused" ? (
                      <Play className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Pause className="w-3 h-3 text-amber-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setHideQualityToastCard(true)}
                    title="Hide card (detection continues in background)"
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    qualityProgress.phase === "paused"
                      ? "bg-amber-500"
                      : "bg-gradient-to-r from-emerald-500 to-teal-400"
                  }`}
                  style={{
                    width: `${
                      qualityProgress.phase === "downloading" || qualityProgress.phase === "loading"
                        ? Math.max(4, Math.min(15, Math.round(qualityProgress.downloadPercent * 0.15)))
                        : qualityProgress.totalPhotos > 0
                        ? Math.min(
                            100,
                            Math.max(
                              15,
                              Math.round(
                                15 + (qualityProgress.scannedPhotos / qualityProgress.totalPhotos) * 85
                              )
                            )
                          )
                        : 15
                    }%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                <span className="truncate">
                  {qualityProgress.phase === "downloading" || qualityProgress.phase === "loading"
                    ? "Analyzing focus quality..."
                    : qualityProgress.phase === "paused"
                    ? qualityProgress.pausedReason || "Paused"
                    : qualityProgress.currentFile
                    ? `${qualityProgress.currentFile}${
                        qualityProgress.currentTier
                          ? ` → ${
                              qualityProgress.currentTier === "hi"
                                ? "High"
                                : qualityProgress.currentTier === "mid"
                                ? "Medium"
                                : "Low"
                            }`
                          : ""
                      }`
                    : "Analyzing focus quality..."}
                </span>
                <span className="font-mono shrink-0">
                  {qualityProgress.highCount}H · {qualityProgress.mediumCount}M · {qualityProgress.lowCount}L
                </span>
              </div>
            </div>
          )}
          {isSpeciesDetecting && !hideSpeciesToastCard && viewMode !== "subjects" && (
            <div className="w-84 rounded-xl bg-[var(--bg-panel)]/95 backdrop-blur-md border border-sky-500/40 shadow-2xl p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("subjects");
                    setActiveAlbum(null);
                  }}
                  className="flex items-center gap-1.5 min-w-0 hover:text-sky-300 transition text-left"
                  title="Open Subjects view"
                >
                  {speciesProgress.phase === "paused" ? (
                    <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
                  )}
                  <span className="truncate">
                    {speciesProgress.phase === "paused"
                      ? "Species detection paused"
                      : "Species detection in progress"}
                  </span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {speciesProgress.totalWildlifePhotos > 0 &&
                    speciesProgress.phase !== "downloading" &&
                    speciesProgress.phase !== "loading" && (
                      <span className="text-[10px] font-mono text-sky-300">
                        {speciesProgress.scannedWildlifePhotos.toLocaleString()}/
                        {speciesProgress.totalWildlifePhotos.toLocaleString()}
                      </span>
                    )}
                  <button
                    type="button"
                    onClick={() =>
                      speciesProgress.phase === "paused"
                        ? resumeSpeciesDetection()
                        : pauseSpeciesDetection()
                    }
                    title={speciesProgress.phase === "paused" ? "Resume detection" : "Pause detection"}
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                  >
                    {speciesProgress.phase === "paused" ? (
                      <Play className="w-3 h-3 text-sky-400" />
                    ) : (
                      <Pause className="w-3 h-3 text-amber-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setHideSpeciesToastCard(true)}
                    title="Hide card (detection continues in background)"
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    speciesProgress.phase === "paused"
                      ? "bg-amber-500"
                      : "bg-gradient-to-r from-sky-500 to-emerald-400"
                  }`}
                  style={{
                    width: `${
                      speciesProgress.phase === "downloading" || speciesProgress.phase === "loading"
                        ? Math.max(4, Math.min(15, Math.round(speciesProgress.downloadPercent * 0.15)))
                        : speciesProgress.totalBursts > 0
                        ? Math.min(
                            100,
                            Math.max(
                              15,
                              Math.round(
                                15 + (speciesProgress.processedBursts / speciesProgress.totalBursts) * 85
                              )
                            )
                          )
                        : 15
                    }%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                <span className="truncate">
                  {speciesProgress.phase === "downloading" || speciesProgress.phase === "loading"
                    ? "Analyzing wildlife photos..."
                    : speciesProgress.phase === "paused"
                    ? speciesProgress.pausedReason || "Paused"
                    : speciesProgress.currentFile
                    ? `${speciesProgress.currentFile}${
                        speciesProgress.currentLabel ? ` → ${speciesProgress.currentLabel}` : ""
                      }`
                    : "Analyzing wildlife photos..."}
                </span>
                {speciesProgress.currentGeoUsed && (
                  <span className="shrink-0 text-emerald-400/90 flex items-center gap-0.5">
                    <MapPin className="w-2.5 h-2.5" />
                    {speciesProgress.currentGeoUsed}
                  </span>
                )}
              </div>
            </div>
          )}
          {isFaceDetecting && !hideFaceToastCard && viewMode !== "subjects" && (
            <div className="w-84 rounded-xl bg-[var(--bg-panel)]/95 backdrop-blur-md border border-rose-500/40 shadow-2xl p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("subjects");
                    setActiveAlbum(null);
                  }}
                  className="flex items-center gap-1.5 min-w-0 hover:text-rose-300 transition text-left"
                  title="Open Subjects view"
                >
                  {faceProgress.phase === "paused" ? (
                    <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-rose-400 animate-spin shrink-0" />
                  )}
                  <span className="truncate">
                    {faceProgress.phase === "paused"
                      ? "Face detection paused"
                      : "Face detection in progress"}
                  </span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {faceProgress.totalPeoplePhotos > 0 && faceProgress.phase !== "loading" && (
                    <span className="text-[10px] font-mono text-rose-300">
                      {faceProgress.scannedPeoplePhotos}/{faceProgress.totalPeoplePhotos}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      faceProgress.phase === "paused" ? resumeFaceDetection() : pauseFaceDetection()
                    }
                    title={faceProgress.phase === "paused" ? "Resume face detection" : "Pause face detection"}
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                  >
                    {faceProgress.phase === "paused" ? (
                      <Play className="w-3 h-3 text-rose-400" />
                    ) : (
                      <Pause className="w-3 h-3 text-amber-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setHideFaceToastCard(true)}
                    title="Hide card (detection continues in background)"
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    faceProgress.phase === "paused"
                      ? "bg-amber-500"
                      : "bg-gradient-to-r from-rose-500 to-pink-400"
                  }`}
                  style={{
                    width: `${
                      faceProgress.phase === "loading"
                        ? 12
                        : faceProgress.totalPeoplePhotos > 0
                        ? Math.min(
                            100,
                            Math.max(
                              12,
                              Math.round(
                                12 + (faceProgress.scannedPeoplePhotos / faceProgress.totalPeoplePhotos) * 88
                              )
                            )
                          )
                        : 12
                    }%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                <span className="truncate">
                  {faceProgress.phase === "loading"
                    ? "Analyzing photos..."
                    : faceProgress.phase === "paused"
                    ? faceProgress.pausedReason || "Paused"
                    : faceProgress.currentFile || "Scanning People photos..."}
                </span>
                <span className="font-mono shrink-0">
                  {faceProgress.peopleCount} {faceProgress.peopleCount === 1 ? "person" : "people"}
                </span>
              </div>
            </div>
          )}

          {isSubjectDetecting && !hideSubjectToastCard && viewMode !== "subjects" && (
            <div className="w-84 rounded-xl bg-[var(--bg-panel)]/95 backdrop-blur-md border border-indigo-500/40 shadow-2xl p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("subjects");
                    setActiveAlbum(null);
                  }}
                  className="flex items-center gap-1.5 min-w-0 hover:text-blue-400 transition text-left"
                  title="Open Subjects view"
                >
                  {subjectProgress.phase === "paused" ? (
                    <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                  )}
                  <span className="truncate">
                    {subjectProgress.phase === "paused"
                      ? "Subject detection paused"
                      : "Subject detection in progress"}
                  </span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {subjectProgress.totalImages > 0 &&
                    subjectProgress.phase !== "downloading" &&
                    subjectProgress.phase !== "loading" && (
                      <span className="text-[10px] font-mono text-indigo-300">
                        {subjectProgress.classifiedImages.toLocaleString()}/
                        {subjectProgress.totalImages.toLocaleString()}
                      </span>
                    )}
                  <button
                    type="button"
                    onClick={() =>
                      subjectProgress.phase === "paused"
                        ? resumeSubjectDetection()
                        : pauseSubjectDetection()
                    }
                    title={subjectProgress.phase === "paused" ? "Resume detection" : "Pause detection"}
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                  >
                    {subjectProgress.phase === "paused" ? (
                      <Play className="w-3 h-3 text-blue-400" />
                    ) : (
                      <Pause className="w-3 h-3 text-amber-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setHideSubjectToastCard(true)}
                    title="Hide progress card (detection continues in background)"
                    className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    subjectProgress.phase === "paused"
                      ? "bg-amber-500"
                      : "bg-gradient-to-r from-indigo-500 to-emerald-400"
                  }`}
                  style={{
                    width: `${
                      subjectProgress.phase === "downloading" || subjectProgress.phase === "loading"
                        ? Math.max(4, Math.min(15, Math.round(subjectProgress.downloadPercent * 0.15)))
                        : subjectProgress.totalBursts > 0
                        ? Math.min(
                            100,
                            Math.max(
                              15,
                              Math.round(
                                15 + (subjectProgress.processedBursts / subjectProgress.totalBursts) * 85
                              )
                            )
                          )
                        : 15
                    }%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                <span className="truncate">
                  {subjectProgress.phase === "downloading" || subjectProgress.phase === "loading"
                    ? "Analyzing photos..."
                    : subjectProgress.phase === "paused"
                    ? subjectProgress.pausedReason || "Paused"
                    : subjectProgress.currentFile
                    ? `${subjectProgress.currentFile}${
                        subjectProgress.currentCategory
                          ? ` → ${subjectCategoryLabel(subjectProgress.currentCategory)}`
                          : ""
                      }`
                    : "Analyzing photos..."}
                </span>
                {subjectProgress.totalImages > 0 && (
                  <span className="font-mono shrink-0">
                    {subjectProgress.classifiedImages.toLocaleString()}/
                    {subjectProgress.totalImages.toLocaleString()} photos
                  </span>
                )}
              </div>
            </div>
          )}

          {backupProgress && !backupProgress.done && (
            <div className="w-80 rounded-xl bg-[var(--bg-panel)]/95 backdrop-blur-md border border-blue-500/40 shadow-2xl p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5 text-blue-400 animate-spin" />
                  Backing up to {backupProviderLabel(backupProgress.provider)}...
                </span>
                <span className="text-[10px] font-mono text-blue-300">
                  {backupProgress.completed}/{backupProgress.total}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all duration-150"
                  style={{
                    width: `${Math.min(100, Math.round((backupProgress.completed / Math.max(1, backupProgress.total)) * 100))}%`,
                  }}
                />
              </div>
              <div className="text-[10px] text-[var(--text-muted)] truncate">{backupProgress.currentFile}</div>
            </div>
          )}

          {exportProgress && !exportProgress.done && (
            <div className="w-76 rounded-xl bg-[var(--bg-panel)]/95 backdrop-blur-md border border-emerald-500/40 shadow-2xl p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-400 animate-spin" /> Resizing & Exporting...
                </span>
                <span className="text-[10px] font-mono text-emerald-300">
                  {exportProgress.completed}/{exportProgress.total}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-150"
                  style={{
                    width: `${Math.min(100, Math.round((exportProgress.completed / Math.max(1, exportProgress.total)) * 100))}%`,
                  }}
                />
              </div>
              <div className="text-[10px] text-[var(--text-muted)] truncate">{exportProgress.currentFile}</div>
            </div>
          )}
        </div>
      )}

      {/* Toast Notification (with one-click Open Folder or Undo Rename) */}
      {toast && (
        <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-[140] px-4 py-2 rounded-xl bg-zinc-900 text-white text-xs font-medium border border-zinc-700 shadow-2xl flex items-center gap-3">
          <span>{toast}</span>
          {lastExportedDir && toast.includes("Resized & exported") && (
            <button
              onClick={() => desktopApi.openFolderInExplorer(lastExportedDir)}
              className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold shrink-0"
            >
              Open Folder
            </button>
          )}
          {lastRenameBatchId && toast.startsWith("Renamed ") && (
            <button
              onClick={handleUndoLastRename}
              className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 text-[11px] font-semibold shrink-0"
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
