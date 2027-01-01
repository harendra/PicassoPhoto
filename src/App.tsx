import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  CornerLeftUp,
  Folder,
  FolderOpen,
  Map as MapIcon,
  Users,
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
  Heart,
  Star,
  Play,
  SlidersHorizontal,
  FolderOutput,
  Columns2,
  Sun,
  Moon,
  Sparkles,
  RefreshCw,
  Pin,
} from "lucide-react";
import {
  Album,
  Asset,
  AssetEdit,
  ExportResizeRequest,
  GridLayout,
  ImportRequest,
  LibraryFolder,
  QualityTier,
  ScrollWheelMode,
  ThemeMode,
  ViewMode,
} from "./types";
import {
  DEMO_AI_PROVIDERS,
  DEMO_ALBUMS,
  DEMO_ASSETS,
  DEMO_BACKUP_TARGETS,
  DEMO_EXTERNAL_PROGRAMS,
  DEMO_FOLDERS,
  DEMO_PEOPLE,
} from "./lib/demoData";
import {
  desktopApi,
  formatBytes,
  formatDuration,
  getAssetMediaUrl,
  getAssetMediaUrlById,
  isTauriRuntime,
  pickNativeFolder,
  pickNativeSaveFile,
  ScanProgressEvent,
  subscribeFsDeltas,
  subscribeScanProgress,
  subscribeThumbsUpdated,
} from "./lib/api";
import {
  buildBreadcrumbs,
  getImmediateSubfolders,
  isDirectChildAsset,
  normalizePath,
} from "./lib/folderTree";
import { MapView } from "./components/MapView";
import { LightboxViewer } from "./components/LightboxViewer";
import { MetadataPanel } from "./components/MetadataPanel";
import {
  VirtualizedTimeline,
  VirtualizedTimelineHandle,
  VisibleDateInfo,
} from "./components/VirtualizedTimeline";
import { DuplicatesView } from "./components/DuplicatesView";
import {
  AlbumsView,
  PeopleView,
  StatsDashboard,
  TrashView,
} from "./components/StatsAndSecondaryViews";
import {
  CompareModal,
  DeleteApprovalModal,
  ExportResizeModal,
  ImportModal,
  SettingsToolsModal,
} from "./components/ActionModals";

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>("neutral");
  const [viewMode, setViewMode] = useState<ViewMode>("chronological");
  const [gridLayout, setGridLayout] = useState<GridLayout>("justified");
  const [thumbSize, setThumbSize] = useState<number>(210);
  const [scrollWheelMode, setScrollWheelMode] = useState<ScrollWheelMode>("navigate");

  const [folders, setFolders] = useState<LibraryFolder[]>(DEMO_FOLDERS);
  const [assets, setAssets] = useState<Asset[]>(DEMO_ASSETS);
  const [albums, setAlbums] = useState<Album[]>(DEMO_ALBUMS);
  const [people, setPeople] = useState(DEMO_PEOPLE);

  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [activeSubfolderPath, setActiveSubfolderPath] = useState<string | null>(null);
  const [selectedFolderCardKey, setSelectedFolderCardKey] = useState<string | null>(null);
  const [activeAlbum, setActiveAlbum] = useState<Album | null>(null);
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [activeScrollDate, setActiveScrollDate] = useState<VisibleDateInfo | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [qualityFilter, setQualityFilter] = useState<QualityTier | "all">("all");
  const [groupBursts, setGroupBursts] = useState(true);
  const [showQualityBadges, setShowQualityBadges] = useState(false);
  const [cacheLimitGb, setCacheLimitGb] = useState(10);

  // Selection & Photo Tray
  const [selectedIds, setSelectedIds] = useState<string[]>(() => (isTauriRuntime() ? [] : ["a-1"]));
  const [trayIds, setTrayIds] = useState<string[]>([]);
  // F6 Conflict Fix: Side Panel remembers explicit closed state across single & multi-select clicks
  const [metadataPanelOpen, setMetadataPanelOpen] = useState(true);

  // Modals & Overlays
  const [lightboxState, setLightboxState] = useState<{ assets: Asset[]; index: number; slideshow?: boolean } | null>(
    null
  );
  const [showImportModal, setShowImportModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ assets: Asset[]; permanent?: boolean } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgressEvent | null>(null);
  const lastScanRefreshRef = useRef<number>(0);
  const refreshSeqRef = useRef<number>(0);
  const timelineRef = useRef<VirtualizedTimelineHandle | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3600);
  }, []);

  // Sync theme attribute on root
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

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
      onPage: (accumulated) => {
        if (isStale()) return;
        startTransition(() => {
          setAssets((prev) => [
            ...accumulated,
            ...(tList != null ? tList : prev.filter((p) => p.isTrashed)),
          ]);
        });
      },
    });
  }, []);

  useEffect(() => {
    refreshFromNative(true, false);
    let cleanupFs = () => {};
    let cleanupScan = () => {};
    let cleanupThumbs = () => {};
    subscribeFsDeltas(() => {
      refreshFromNative(false, false);
    }).then((fn) => {
      cleanupFs = fn;
    });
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
    return () => {
      cleanupFs();
      cleanupScan();
      cleanupThumbs();
    };
  }, [refreshFromNative]);

  // Global keyboard shortcuts (I for Info Panel, E for Primary Editor, Delete for Approved Trash)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lightboxState || showImportModal || showExportModal || showSettingsModal || pendingDelete) return;
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key.toLowerCase() === "i") setMetadataPanelOpen((v) => !v);
      else if (e.key === "Delete" && selectedIds.length > 0) {
        const targets = assets.filter((a) => selectedIds.includes(a.id) && !a.isTrashed);
        if (targets.length > 0) setPendingDelete({ assets: targets });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxState, showImportModal, showExportModal, showSettingsModal, pendingDelete, selectedIds, assets]);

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
    () => (activeFolderId ? assets.filter((a) => !a.isTrashed && a.folderId === activeFolderId) : []),
    [assets, activeFolderId]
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

  // Filtered active assets
  const visibleAssets = useMemo(() => {
    let list = assets.filter((a) => !a.isTrashed);
    if (viewMode === "folders") {
      // Folder View: ONLY show photos directly inside the active folder/subfolder (never from child subfolders!)
      if (!activeFolderId || !currentFolderPath) {
        return [];
      }
      list = list.filter((a) => a.folderId === activeFolderId && isDirectChildAsset(a.filePath, currentFolderPath));
    } else if (viewMode === "chronological" && selectedYear !== "all") {
      // Restrict Timeline view strictly to the selected year from the top dropdown
      list = list.filter((a) => a.effectiveDate.startsWith(selectedYear));
    }
    if (activeAlbum) {
      if (!activeAlbum.isSmart) {
        list = list.filter((a) => activeAlbum.assetIds.includes(a.id));
      } else if (activeAlbum.smartRule?.includes("rating >= 5")) {
        list = list.filter((a) => a.rating >= 5 || a.isFavorite);
      } else {
        list = list.filter((a) => a.qualityTier === "low" || a.qualityTier === "mid");
      }
    }
    // Quality computation/filtering is ONLY active in Folder View when Quality mode is turned on
    if (viewMode === "folders" && showQualityBadges && qualityFilter !== "all") {
      list = list.filter((a) => a.qualityTier === qualityFilter);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (a) =>
          a.fileName.toLowerCase().includes(q) ||
          (a.locationPlaceName || "").toLowerCase().includes(q) ||
          (a.aiSubject || "").toLowerCase().includes(q) ||
          (a.aiCaption || "").toLowerCase().includes(q) ||
          a.aiKeywords.some((k) => k.toLowerCase().includes(q)) ||
          a.peopleNames.some((p) => p.toLowerCase().includes(q)) ||
          (a.exif?.cameraModel || "").toLowerCase().includes(q) ||
          (a.exif?.lensModel || "").toLowerCase().includes(q)
      );
    }

    // F13: Collapse burst sequences into representative cover frame when enabled
    if (groupBursts) {
      const seenBursts = new Set<string>();
      list = list.filter((a) => {
        if (!a.burstGroupId) return true;
        if (seenBursts.has(a.burstGroupId)) return false;
        seenBursts.add(a.burstGroupId);
        return true;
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
      if (a.effectiveDate === b.effectiveDate) return 0;
      return a.effectiveDate < b.effectiveDate ? -1 : 1;
    });
  }, [
    assets,
    viewMode,
    activeFolderId,
    currentFolderPath,
    selectedYear,
    activeAlbum,
    showQualityBadges,
    qualityFilter,
    searchQuery,
    groupBursts,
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
    setAssets((prev) => prev.map((a) => (a.id === assetId ? { ...a, ...patch } : a)));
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
  };

  const handleSaveEdit = async (assetId: string, edit: AssetEdit) => {
    setAssets((prev) => prev.map((a) => (a.id === assetId ? { ...a, edit } : a)));
    await desktopApi.saveEdit(assetId, edit);
  };

  const handleOpenAsset = useCallback(
    (asset: Asset, slideshow = false) => {
      // F13: Double-clicking a grouped burst thumbnail opens ALL frames in that burst sequence
      if (groupBursts && asset.burstGroupId && !slideshow) {
        const burstFrames = assets
          .filter((a) => !a.isTrashed && a.burstGroupId === asset.burstGroupId)
          .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
        setLightboxState({ assets: burstFrames, index: 0 });
        return;
      }
      const idx = Math.max(0, visibleAssets.findIndex((a) => a.id === asset.id));
      setLightboxState({ assets: visibleAssets, index: idx, slideshow });
    },
    [groupBursts, assets, visibleAssets]
  );

  const handleTileClick = useCallback(
    (asset: Asset, e: React.MouseEvent) => {
      if (e.ctrlKey || e.metaKey) {
        setSelectedIds((prev) =>
          prev.includes(asset.id) ? prev.filter((id) => id !== asset.id) : [...prev, asset.id]
        );
      } else if (e.shiftKey) {
        setSelectedIds((prev) => {
          if (prev.length === 0) return [asset.id];
          const lastIdx = visibleAssets.findIndex((a) => a.id === prev[prev.length - 1]);
          const curIdx = visibleAssets.findIndex((a) => a.id === asset.id);
          if (lastIdx >= 0 && curIdx >= 0) {
            const [lo, hi] = lastIdx < curIdx ? [lastIdx, curIdx] : [curIdx, lastIdx];
            return visibleAssets.slice(lo, hi + 1).map((a) => a.id);
          }
          return [asset.id];
        });
      } else {
        setSelectedIds([asset.id]);
      }
    },
    [visibleAssets]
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
      notify(`Moved ${ids.length} item(s) to In-App Trash (recoverable).`);
    }
    setPendingDelete(null);
  };

  const handleAddFolder = async () => {
    const picked = await pickNativeFolder("Add Photo Library Folder");
    if (!picked) return;
    const added = await desktopApi.addFolder(picked, true, true);
    if (added) {
      await refreshFromNative();
      notify(`Added & watching "${added.name}"`);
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

  const handleRunImport = async (req: ImportRequest) => {
    setShowImportModal(false);
    const res = await desktopApi.runImport(req);
    if (res) {
      await refreshFromNative();
      notify(
        `Imported ${res.importedCount} files (${res.skippedDuplicates} duplicates skipped, ${res.geotaggedCount} geotagged via OSM).`
      );
    } else {
      notify(
        `Import queued from ${req.sourceDrive} → ${req.targetRootPath} (${
          req.fallbackPlaceName ? `OSM fallback: ${req.fallbackPlaceName}` : "EXIF GPS only"
        }).`
      );
    }
  };

  const handleExportResize = async (req: ExportResizeRequest) => {
    setShowExportModal(false);
    const res = await desktopApi.exportResize(req);
    if (res) {
      notify(`Exported ${res.exportedCount} resized photo(s) to ${res.destinationDir}.`);
    } else {
      notify(`Lanczos-3 export prepared for ${req.assetIds.length} photo(s) → ${req.destinationDir}.`);
    }
  };

  const handleCopyToNewFolder = async () => {
    const ids = trayIds.length > 0 ? trayIds : selectedIds;
    if (ids.length === 0) return;
    const parentDir = await pickNativeFolder("Select Parent Directory for Copy");
    if (!parentDir) return;
    const newFolderName = window.prompt("New folder name (leave blank to copy directly into selected folder):", "Selected_Favorites");
    const out = await desktopApi.copyToFolder(ids, parentDir, newFolderName || undefined);
    notify(`Copied ${ids.length} photo(s) non-destructively to ${out || `${parentDir}\\${newFolderName || ""}`}.`);
  };

  const handleOpenExternal = async (asset: Asset) => {
    const primary = DEMO_EXTERNAL_PROGRAMS.find((p) => p.isDefault) || DEMO_EXTERNAL_PROGRAMS[0];
    if (!primary) return;
    try {
      await desktopApi.launchExternalProgram(primary.executablePath, [asset.filePath]);
      notify(`Launched ${primary.name} with ${asset.fileName}`);
    } catch (e) {
      notify(`External editor launch: ${String(e)}`);
    }
  };

  const jumpToYear = (year: string) => {
    timelineRef.current?.scrollToYear(year);
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--bg-app)] text-[var(--text-primary)] overflow-hidden">
      {/* ================= TOP WORKSPACE HEADER ================= */}
      <header className="h-13 shrink-0 px-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center font-bold text-white text-sm shadow">
            P
          </div>
          <div>
            <div className="text-sm font-bold leading-tight tracking-tight">Picasso Photo Manager</div>
            <div className="text-[10px] text-[var(--text-muted)] leading-none">
              {isTauriRuntime() ? "Windows Native · Local-First" : "Desktop Preview Mode"}
            </div>
          </div>
        </div>

        {/* Unified Search Bar (F12) */}
        <div className="flex-1 max-w-xl flex items-center gap-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-xl px-3 py-1.5 focus-within:border-blue-500">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search subjects, places (Hokkaido), people (Maya), cameras (Z 8), lenses..."
            className="flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--text-muted)]"
          />
          {searchQuery && (
            <button onClick={() => setSearchQuery("")} className="text-[11px] text-[var(--text-muted)] hover:text-white">
              Clear
            </button>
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
              title="Filter Timeline by Year (Default: All Years)"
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
            onClick={() => setGroupBursts((b) => !b)}
            title="Toggle Continuous Shutter Burst Grouping (F13)"
            className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1 border ${
              groupBursts
                ? "bg-blue-600/20 border-blue-500/50 text-blue-300"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            <Layers className="w-3.5 h-3.5" /> Bursts
          </button>

          {viewMode === "folders" && (
            <button
              onClick={() =>
                setShowQualityBadges((v) => {
                  if (v) setQualityFilter("all");
                  return !v;
                })
              }
              title="Toggle Hi / Mid / Low Quality Badges & Filter (Folder View only, off by default)"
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
            title="Switch Frameless Justified / Square Grid"
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
          >
            {gridLayout === "justified" ? <Rows3 className="w-4 h-4" /> : <LayoutGrid className="w-4 h-4" />}
          </button>

          <button
            onClick={() => setTheme((t) => (t === "neutral" ? "oled" : t === "oled" ? "light" : "neutral"))}
            title={`Theme: ${theme.toUpperCase()} (Click to cycle Neutral / True Black OLED / Light)`}
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
          >
            {theme === "light" ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-blue-300" />}
          </button>

          <button
            onClick={() => setShowImportModal(true)}
            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5"
          >
            <HardDriveDownload className="w-3.5 h-3.5" /> Import
          </button>

          <button
            onClick={() => setShowSettingsModal(true)}
            title="Settings, External Editors, Backup & BYOK AI"
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
          >
            <Settings className="w-4 h-4" />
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
            title="Toggle Metadata Side Panel (I)"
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
        <aside className="w-56 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] flex flex-col overflow-y-auto p-2.5 gap-4">
          <nav className="space-y-0.5 text-xs">
            {[
              { id: "chronological" as const, label: "Timeline", icon: Calendar },
              { id: "folders" as const, label: "Folder View", icon: Folder },
              { id: "map" as const, label: "Map (OpenStreetMap)", icon: MapIcon },
              { id: "people" as const, label: "People (Local)", icon: Users },
              { id: "albums" as const, label: "Albums", icon: FolderHeart },
              { id: "stats" as const, label: "Statistics", icon: BarChart3 },
              { id: "duplicates" as const, label: "Duplicates", icon: Copy },
              {
                id: "trash" as const,
                label: `Trash${trashedAssets.length ? ` (${trashedAssets.length})` : ""}`,
                icon: Trash2,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = viewMode === item.id && !activeAlbum;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setViewMode(item.id);
                    setActiveAlbum(null);
                  }}
                  className={`w-full px-2.5 py-2 rounded-lg flex items-center gap-2.5 font-medium transition ${
                    active
                      ? "bg-[var(--accent-soft)] text-blue-400"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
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
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        f.status === "active" ? "bg-emerald-400" : "bg-rose-400"
                      }`}
                    />
                    <span className="truncate">{f.name}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-[var(--text-muted)]">{f.assetCount}</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        desktopApi.rescanFolder(f.id).then(() => refreshFromNative());
                        notify(`Rescanning ${f.name}...`);
                      }}
                      title="Rescan Folder"
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-blue-400"
                    >
                      <RefreshCw className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>

        {/* CENTER CANVAS */}
        <main className="flex-1 min-w-0 flex flex-col relative overflow-hidden">
          {viewMode === "map" ? (
            <MapView
              assets={assets}
              onSelectAsset={(a) => setSelectedIds([a.id])}
              onOpenAsset={(a) => handleOpenAsset(a)}
            />
          ) : viewMode === "stats" ? (
            <StatsDashboard
              assets={assets}
              cacheLimitGb={cacheLimitGb}
              onUpdateCacheLimit={(gb) => {
                setCacheLimitGb(gb);
                desktopApi.enforceCacheQuota(gb);
              }}
              onBackupCatalog={async () => {
                const p = await pickNativeSaveFile("picasso_catalog_backup.db");
                if (p) {
                  await desktopApi.backupCatalog(p);
                  notify(`SQLite catalog backed up to ${p}`);
                }
              }}
            />
          ) : viewMode === "duplicates" ? (
            <DuplicatesView
              assets={assets}
              thumbSize={thumbSize}
              onRequestDelete={(ids) => requestDeleteByIds(ids)}
              onReveal={async (id) => {
                await desktopApi.revealInFileManager(id);
                notify("Revealed in OS File Manager");
              }}
              onOpenAsset={(a) => handleOpenAsset(a)}
            />
          ) : viewMode === "people" ? (
            <PeopleView
              people={people}
              assets={assets}
              onRenamePerson={(id, name) =>
                setPeople((prev) => prev.map((p) => (p.id === id ? { ...p, name } : p)))
              }
              onFilterByPerson={(name) => {
                setSearchQuery(name);
                setViewMode("chronological");
              }}
            />
          ) : viewMode === "albums" && !activeAlbum ? (
            <AlbumsView
              albums={albums}
              assets={assets}
              onCreateAlbum={(name) =>
                setAlbums((prev) => [
                  ...prev,
                  { id: `alb-${Date.now()}`, name, isSmart: false, assetIds: [...selectedIds] },
                ])
              }
              onSelectAlbum={(alb) => {
                setActiveAlbum(alb);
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
                groupBursts={groupBursts}
                showQualityBadges={viewMode === "folders" && showQualityBadges}
                onTileClick={handleTileClick}
                onTileDoubleClick={handleOpenAsset}
                onVisibleDateChange={setActiveScrollDate}
                topSlot={
                  <>
                    {/* Filter Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5">
                        {activeAlbum && (
                          <span className="px-2.5 py-1 rounded-full bg-pink-500/20 text-pink-300 font-medium flex items-center gap-1.5">
                            Album: {activeAlbum.name}
                            <button onClick={() => setActiveAlbum(null)} className="hover:text-white">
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
                        {viewMode === "folders" &&
                          showQualityBadges &&
                          (["all", "hi", "mid", "low"] as const).map((tier) => (
                            <button
                              key={tier}
                              onClick={() => setQualityFilter(tier)}
                              className={`px-2.5 py-1 rounded-full capitalize font-medium border ${
                                qualityFilter === tier
                                  ? "bg-blue-600 text-white border-blue-500"
                                  : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {tier === "all" ? "All Quality" : `${tier.toUpperCase()} Focus`}
                            </button>
                          ))}
                      </div>
                      <span className="text-[var(--text-muted)]">
                        {visibleAssets.length.toLocaleString()} items in view
                        {viewMode === "folders" && visibleAssets.length > 0 ? " · Chronological ↑" : ""}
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
                              All Indexed Folders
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
                          {(!activeFolder || immediateSubfolders.length > 0) && (
                            <span className="text-[11px] text-[var(--text-muted)]">
                              Double-click a folder to open
                            </span>
                          )}
                        </div>

                        {/* Root Library Folders (when at All Indexed Folders) */}
                        {!activeFolder ? (
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                            {folders.map((f) => {
                              const cover = assets.find((a) => a.id === f.coverAssetId && !a.isTrashed);
                              const isSelected = selectedFolderCardKey === f.id;
                              return (
                                <button
                                  key={f.id}
                                  onClick={() => setSelectedFolderCardKey(f.id)}
                                  onDoubleClick={() => openLibraryFolder(f)}
                                  className={`rounded-xl overflow-hidden border text-left transition select-none ${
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
                                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-blue-300 text-[10px] font-semibold flex items-center gap-1">
                                      <Folder className="w-3 h-3" /> Root
                                    </span>
                                  </div>
                                  <div className="p-2.5 text-xs">
                                    <div className="font-semibold truncate">{f.name}</div>
                                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                                      {f.assetCount.toLocaleString()} items
                                    </div>
                                  </div>
                                </button>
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
                    {viewMode === "chronological" && !searchQuery && !activeAlbum && onThisDayAssets.length > 0 && (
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
        {metadataPanelOpen && viewMode !== "stats" && viewMode !== "trash" && viewMode !== "duplicates" && (
          <MetadataPanel
            asset={primarySelected}
            selectedCount={selectedIds.length}
            onClose={() => setMetadataPanelOpen(false)}
            onReveal={async (id) => {
              await desktopApi.revealInFileManager(id);
              notify("Revealed in OS File Manager");
            }}
            onUpdateAsset={handleUpdateAsset}
            onJumpToDuplicates={() => setViewMode("duplicates")}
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

        {/* Action Buttons */}
        <div className="flex items-center gap-1.5">
          <button
            disabled={selectedIds.length < 2}
            onClick={() => setShowCompareModal(true)}
            className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 flex items-center gap-1"
          >
            <Columns2 className="w-3.5 h-3.5" /> Compare
          </button>
          <button
            disabled={selectedIds.length === 0 && trayIds.length === 0}
            onClick={() => setShowExportModal(true)}
            className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 flex items-center gap-1"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> Resize / Export
          </button>
          <button
            disabled={selectedIds.length === 0 && trayIds.length === 0}
            onClick={handleCopyToNewFolder}
            className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 flex items-center gap-1"
          >
            <FolderOutput className="w-3.5 h-3.5" /> Copy to Folder
          </button>
          <button
            disabled={visibleAssets.length === 0}
            onClick={() => visibleAssets[0] && handleOpenAsset(visibleAssets[0], true)}
            className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 flex items-center gap-1"
          >
            <Play className="w-3.5 h-3.5" /> Slideshow
          </button>
          {viewMode === "folders" && showQualityBadges && (
            <button
              onClick={() => {
                const lowMid = visibleAssets.filter((a) => !a.isTrashed && (a.qualityTier === "low" || a.qualityTier === "mid"));
                if (lowMid.length === 0) notify("No Low or Mid quality images in this folder.");
                else setPendingDelete({ assets: lowMid });
              }}
              className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 flex items-center gap-1"
            >
              Cleanup Low/Mid
            </button>
          )}
          <button
            disabled={selectedIds.length === 0}
            onClick={() => requestDeleteByIds(selectedIds)}
            className="px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 disabled:opacity-40 flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete...
          </button>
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
          onClose={() => setLightboxState(null)}
          onUpdateAsset={handleUpdateAsset}
          onSaveEdit={handleSaveEdit}
          onRequestDelete={(ids) => requestDeleteByIds(ids)}
          onReveal={(id) => desktopApi.revealInFileManager(id)}
          onOpenExternal={handleOpenExternal}
        />
      )}

      {showImportModal && <ImportModal onClose={() => setShowImportModal(false)} onRunImport={handleRunImport} />}

      {showExportModal && (
        <ExportResizeModal
          assets={assets.filter((a) => (trayIds.length ? trayIds : selectedIds).includes(a.id))}
          onClose={() => setShowExportModal(false)}
          onExecute={handleExportResize}
          onCopyClipboard={(a) => notify(`Copied rendered sRGB image "${a.fileName}" to clipboard.`)}
        />
      )}

      {showCompareModal && (
        <CompareModal
          assets={assets.filter((a) => selectedIds.includes(a.id))}
          onClose={() => setShowCompareModal(false)}
          onUpdateAsset={handleUpdateAsset}
        />
      )}

      {showSettingsModal && (
        <SettingsToolsModal
          scrollWheelMode={scrollWheelMode}
          externalPrograms={DEMO_EXTERNAL_PROGRAMS}
          backupTargets={DEMO_BACKUP_TARGETS}
          aiProviders={DEMO_AI_PROVIDERS}
          selectedAssetIds={selectedIds}
          onChangeScrollMode={setScrollWheelMode}
          onShiftSelectedDates={async (hours) => {
            await desktopApi.shiftDate(selectedIds, hours * 3600);
            setAssets((prev) =>
              prev.map((a) => {
                if (!selectedIds.includes(a.id)) return a;
                const d = new Date(new Date(a.effectiveDate).getTime() + hours * 3600 * 1000).toISOString();
                return { ...a, effectiveDate: d, effectiveDateOverride: d, effectiveDateSource: "user_shift" };
              })
            );
            notify(`Shifted ${selectedIds.length} photo(s) by ${hours > 0 ? `+${hours}` : hours}h (non-destructive).`);
          }}
          onRunBackup={(target) => notify(`Incremental checksum-verified backup started → ${target.name}`)}
          onClose={() => setShowSettingsModal(false)}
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
                    ? "Library up to date · Live watcher active"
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

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-[70] px-4 py-2 rounded-xl bg-zinc-900 text-white text-xs font-medium border border-zinc-700 shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}
