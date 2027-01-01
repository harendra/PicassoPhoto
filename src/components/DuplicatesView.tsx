import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckSquare,
  Copy,
  FolderOpen,
  Image as ImageIcon,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type { Asset } from "../types";
import { backupProviderLabel, formatBytes, getAssetMediaUrl } from "../lib/api";
import { getParentDir, normalizePath } from "../lib/folderTree";
import { CloudBackedUpIcon } from "./CloudBackupIcons";

interface DuplicateGroupItem {
  hash: string;
  members: Asset[];
  cover: Asset;
  count: number;
  reclaimableBytes: number;
  year: string;
  month: string; // YYYY-MM
  folders: string[];
}

interface DuplicatesViewProps {
  assets: Asset[];
  thumbSize: number;
  onRequestDelete: (assetIds: string[]) => void;
  onReveal: (assetId: string) => void;
  onOpenAsset: (asset: Asset) => void;
  onContextMenuAsset?: (asset: Asset, e: React.MouseEvent) => void;
}

const GAP = 8;
const OVERSCAN_PX = 700;
const MONTH_NAMES = [
  "",
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split("-");
  const idx = parseInt(m || "", 10);
  return idx >= 1 && idx <= 12 ? `${MONTH_NAMES[idx]} ${y}` : ym;
}

function shortFolderLabel(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join("/")}`;
}

/**
 * Calm, True-Virtualized Duplicate Image Manager (F9):
 * - Renders standard photo thumbnails with a crisp top count badge (never crashes on 64k+ libraries)
 * - Filter & batch-select by Folder, Year, Month, or individual tile selection
 * - One-click "Keep One Copy" (always goes through F23 DeleteApprovalModal)
 * - Click any thumbnail to open the right-hand Duplicate Details Sidebar
 */
export const DuplicatesView: React.FC<DuplicatesViewProps> = ({
  assets,
  thumbSize,
  onRequestDelete,
  onReveal,
  onOpenAsset,
  onContextMenuAsset,
}) => {
  const [folderFilter, setFolderFilter] = useState<string>("all");
  const [yearFilter, setYearFilter] = useState<string>("all");
  const [monthFilter, setMonthFilter] = useState<string>("all");
  const [selectedHashes, setSelectedHashes] = useState<Set<string>>(() => new Set());
  const [lastSelectedHash, setLastSelectedHash] = useState<string | null>(null);
  const [activeHash, setActiveHash] = useState<string | null>(null);
  const [keepOverrideByHash, setKeepOverrideByHash] = useState<Record<string, string>>({});

  // Virtualized scroll container state
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 960, height: 680 });
  const [scrollTop, setScrollTop] = useState(0);
  const liveScrollTopRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const activeHashRef = useRef<string | null>(activeHash);
  activeHashRef.current = activeHash;
  const prevDupLayoutRef = useRef<{
    filteredGroups: DuplicateGroupItem[];
    cols: number;
    rowHeight: number;
    tileSize: number;
    viewportHeight: number;
  } | null>(null);

  // Build exact SHA-256 duplicate groups in O(N)
  const allGroups = useMemo<DuplicateGroupItem[]>(() => {
    const byHash = new Map<string, Asset[]>();
    for (const a of assets) {
      if (a.isTrashed || !a.sha256Hash) continue;
      let list = byHash.get(a.sha256Hash);
      if (!list) {
        list = [];
        byHash.set(a.sha256Hash, list);
      }
      list.push(a);
    }

    const groups: DuplicateGroupItem[] = [];
    for (const [hash, members] of byHash.entries()) {
      if (members.length < 2) continue;
      // Sort members cleanly so the default kept copy is predictable (favorited/rated first, then earliest path/date)
      members.sort((a, b) => {
        if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
        if (a.rating !== b.rating) return b.rating - a.rating;
        if (a.effectiveDate !== b.effectiveDate) return a.effectiveDate < b.effectiveDate ? -1 : 1;
        return a.filePath.length - b.filePath.length;
      });
      const cover = members[0];
      const folderSet = new Set<string>();
      for (const m of members) {
        const dir = getParentDir(normalizePath(m.filePath));
        if (dir) folderSet.add(dir);
      }
      const eff = cover.effectiveDate || "";
      groups.push({
        hash,
        members,
        cover,
        count: members.length,
        reclaimableBytes: cover.fileSizeBytes * (members.length - 1),
        year: eff.slice(0, 4),
        month: eff.slice(0, 7),
        folders: Array.from(folderSet),
      });
    }

    // Show newest duplicate groups first (calm, familiar chronological flow)
    groups.sort((a, b) => {
      if (a.cover.effectiveDate === b.cover.effectiveDate) return b.count - a.count;
      return a.cover.effectiveDate < b.cover.effectiveDate ? 1 : -1;
    });
    return groups;
  }, [assets]);

  // Distinct dropdown options for Folder, Year, Month
  const folderOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of allGroups) {
      for (const f of g.folders) {
        counts.set(f, (counts.get(f) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [allGroups]);

  const yearOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of allGroups) {
      if (g.year) counts.set(g.year, (counts.get(g.year) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [allGroups]);

  const monthOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of allGroups) {
      if (yearFilter !== "all" && g.year !== yearFilter) continue;
      if (folderFilter !== "all" && !g.folders.includes(folderFilter)) continue;
      if (g.month) counts.set(g.month, (counts.get(g.month) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [allGroups, yearFilter, folderFilter]);

  // Reset month filter if it no longer exists under the newly selected year/folder
  useEffect(() => {
    if (monthFilter !== "all" && !monthOptions.some(([m]) => m === monthFilter)) {
      setMonthFilter("all");
    }
  }, [monthFilter, monthOptions]);

  // Filtered groups matching Folder / Year / Month selectors
  const filteredGroups = useMemo(() => {
    return allGroups.filter((g) => {
      if (folderFilter !== "all" && !g.folders.includes(folderFilter)) return false;
      if (yearFilter !== "all" && g.year !== yearFilter) return false;
      if (monthFilter !== "all" && g.month !== monthFilter) return false;
      return true;
    });
  }, [allGroups, folderFilter, yearFilter, monthFilter]);

  // Prune stale selections/activeHash when assets are trashed
  useEffect(() => {
    const valid = new Set(allGroups.map((g) => g.hash));
    setSelectedHashes((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((h) => {
        if (valid.has(h)) next.add(h);
        else changed = true;
      });
      return changed ? next : prev;
    });
    if (activeHash && !valid.has(activeHash)) {
      setActiveHash(null);
    }
  }, [allGroups, activeHash]);

  // Synchronously re-measure before paint when Duplicate Info sidebar opens or closes
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nextW = Math.max(320, el.clientWidth - 32);
    const nextH = Math.max(240, el.clientHeight);
    setViewport((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
  }, [activeHash]);

  // Track virtualized scroll container size with debounce
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let timer: number | null = null;
    const apply = () => {
      const nextW = Math.max(320, el.clientWidth - 32);
      const nextH = Math.max(240, el.clientHeight);
      setViewport((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
    };
    apply();
    const ro = new ResizeObserver(() => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(apply, 100);
    });
    ro.observe(el);
    return () => {
      if (timer != null) window.clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  const tileTarget = Math.max(130, Math.min(260, thumbSize));
  const cols = Math.max(2, Math.floor((viewport.width + GAP) / (tileTarget + GAP)));
  const tileSize = Math.floor((viewport.width - GAP * (cols - 1)) / cols);
  const rowHeight = tileSize + GAP;
  const totalRows = Math.ceil(filteredGroups.length / cols);
  const totalHeight = totalRows * rowHeight;

  // Keep clicked/visible duplicate tile anchored in view when sidebar opens/closes or thumb size changes
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prev = prevDupLayoutRef.current;

    if (
      prev &&
      prev.filteredGroups === filteredGroups &&
      (prev.cols !== cols || prev.rowHeight !== rowHeight)
    ) {
      const prevScroll = liveScrollTopRef.current;
      const curViewportH = el.clientHeight || viewport.height;
      let nextScrollTop: number | null = null;

      const anchorHash = activeHashRef.current;
      if (anchorHash) {
        const idx = filteredGroups.findIndex((g) => g.hash === anchorHash);
        if (idx >= 0) {
          const prevTop = Math.floor(idx / prev.cols) * prev.rowHeight;
          const prevOffsetInView = prevTop - prevScroll;
          const wasInView =
            prevOffsetInView + prev.tileSize >= -24 && prevOffsetInView <= prev.viewportHeight + 24;
          if (wasInView) {
            const newTop = Math.floor(idx / cols) * rowHeight;
            const maxOffset = Math.max(8, curViewportH - tileSize - 8);
            const targetOffset = Math.max(8, Math.min(prevOffsetInView, maxOffset));
            nextScrollTop = Math.max(0, Math.round(newTop - targetOffset));
          }
        }
      }

      if (nextScrollTop === null && prevScroll > 0 && filteredGroups.length > 0) {
        const prevRow = Math.floor(prevScroll / Math.max(1, prev.rowHeight));
        const firstIdx = Math.min(filteredGroups.length - 1, prevRow * prev.cols);
        const prevOffsetInView = prevRow * prev.rowHeight - prevScroll;
        const newTop = Math.floor(firstIdx / cols) * rowHeight;
        nextScrollTop = Math.max(0, Math.round(newTop - prevOffsetInView));
      }

      if (nextScrollTop !== null) {
        el.scrollTop = nextScrollTop;
        const actualTop = el.scrollTop;
        liveScrollTopRef.current = actualTop;
        setScrollTop(actualTop);
      }
    }

    prevDupLayoutRef.current = {
      filteredGroups,
      cols,
      rowHeight,
      tileSize,
      viewportHeight: el.clientHeight || viewport.height,
    };
  }, [filteredGroups, cols, rowHeight, tileSize, viewport.height]);

  const startRow = Math.max(0, Math.floor((scrollTop - OVERSCAN_PX) / Math.max(1, rowHeight)));
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + viewport.height + OVERSCAN_PX) / Math.max(1, rowHeight)));

  const handleScroll = () => {
    if (scrollRef.current) {
      liveScrollTopRef.current = scrollRef.current.scrollTop;
    }
    if (rafRef.current != null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (scrollRef.current) {
        liveScrollTopRef.current = scrollRef.current.scrollTop;
        setScrollTop(scrollRef.current.scrollTop);
      }
    });
  };

  const getKeptAssetId = useCallback(
    (g: DuplicateGroupItem): string => {
      const override = keepOverrideByHash[g.hash];
      if (override && g.members.some((m) => m.id === override)) return override;
      return g.members[0].id;
    },
    [keepOverrideByHash]
  );

  const toggleSelectHash = useCallback(
    (hash: string, e?: React.MouseEvent) => {
      if (e?.shiftKey && lastSelectedHash) {
        const a = filteredGroups.findIndex((g) => g.hash === lastSelectedHash);
        const b = filteredGroups.findIndex((g) => g.hash === hash);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          setSelectedHashes((prev) => {
            const next = new Set(prev);
            for (let i = lo; i <= hi; i++) next.add(filteredGroups[i].hash);
            return next;
          });
          setLastSelectedHash(hash);
          return;
        }
      }
      setSelectedHashes((prev) => {
        const next = new Set(prev);
        if (next.has(hash)) next.delete(hash);
        else next.add(hash);
        return next;
      });
      setLastSelectedHash(hash);
    },
    [filteredGroups, lastSelectedHash]
  );

  const handleTileClick = useCallback(
    (group: DuplicateGroupItem, e: React.MouseEvent) => {
      // Always display the Duplicates Info Sidebar for the clicked thumbnail
      setActiveHash(group.hash);
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        toggleSelectHash(group.hash, e);
      } else {
        setLastSelectedHash(group.hash);
      }
    },
    [toggleSelectHash]
  );

  const selectAllFiltered = () => {
    setSelectedHashes(new Set(filteredGroups.map((g) => g.hash)));
  };

  const clearSelection = () => {
    setSelectedHashes(new Set());
  };

  // Compute redundant IDs for all selected groups ("Keep One Copy")
  const selectedRedundantStats = useMemo(() => {
    let redundantIds: string[] = [];
    let bytes = 0;
    let groupCount = 0;
    for (const g of allGroups) {
      if (!selectedHashes.has(g.hash)) continue;
      groupCount++;
      const keepId = getKeptAssetId(g);
      for (const m of g.members) {
        if (m.id !== keepId) {
          redundantIds.push(m.id);
          bytes += m.fileSizeBytes;
        }
      }
    }
    return { groupCount, redundantIds, bytes };
  }, [allGroups, selectedHashes, getKeptAssetId]);

  const totalReclaimable = useMemo(
    () => filteredGroups.reduce((s, g) => s + g.reclaimableBytes, 0),
    [filteredGroups]
  );

  const activeGroup = useMemo(
    () => (activeHash ? allGroups.find((g) => g.hash === activeHash) || null : null),
    [allGroups, activeHash]
  );

  const handleKeepOneForGroup = (g: DuplicateGroupItem) => {
    const keepId = getKeptAssetId(g);
    const redundant = g.members.filter((m) => m.id !== keepId).map((m) => m.id);
    if (redundant.length > 0) onRequestDelete(redundant);
  };

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden">
      {/* LEFT / MAIN VIRTUALIZED DUPLICATE THUMBNAIL GRID */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Calm, Compact Filter & Selection Toolbar */}
        <div className="shrink-0 px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Copy className="w-4 h-4 text-amber-400 shrink-0" />
              <h2 className="text-sm font-bold tracking-tight">Duplicates</h2>
              <span className="text-xs text-[var(--text-muted)]">
                {filteredGroups.length.toLocaleString()} photo{filteredGroups.length === 1 ? "" : "s"} with duplicates ·{" "}
                {formatBytes(totalReclaimable)} reclaimable
              </span>
            </div>

            <div className="flex items-center gap-2">
              {selectedRedundantStats.groupCount > 0 && (
                <button
                  onClick={clearSelection}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)]"
                >
                  Clear ({selectedRedundantStats.groupCount})
                </button>
              )}
              <button
                disabled={selectedRedundantStats.redundantIds.length === 0}
                onClick={() => onRequestDelete(selectedRedundantStats.redundantIds)}
                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {selectedRedundantStats.redundantIds.length > 0
                  ? `Keep One Copy · Trash ${selectedRedundantStats.redundantIds.length.toLocaleString()} (${formatBytes(
                      selectedRedundantStats.bytes
                    )})`
                  : "Keep One Copy"}
              </button>
            </div>
          </div>

          {/* Filter & Select by: (a) Folder, (b) Year, (c) Month, (d) Individual / Select All */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={folderFilter}
              onChange={(e) => {
                setFolderFilter(e.target.value);
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
                liveScrollTopRef.current = 0;
                setScrollTop(0);
              }}
              className="max-w-56 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-xs outline-none"
              title="Filter duplicates by Folder"
            >
              <option value="all">All Folders ({folderOptions.length})</option>
              {folderOptions.map(([dir, cnt]) => (
                <option key={dir} value={dir}>
                  {shortFolderLabel(dir)} ({cnt})
                </option>
              ))}
            </select>

            <select
              value={yearFilter}
              onChange={(e) => {
                setYearFilter(e.target.value);
                setMonthFilter("all");
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
                liveScrollTopRef.current = 0;
                setScrollTop(0);
              }}
              className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-xs outline-none"
              title="Filter duplicates by Year"
            >
              <option value="all">All Years</option>
              {yearOptions.map(([yr, cnt]) => (
                <option key={yr} value={yr}>
                  {yr} ({cnt})
                </option>
              ))}
            </select>

            <select
              value={monthFilter}
              onChange={(e) => {
                setMonthFilter(e.target.value);
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
                liveScrollTopRef.current = 0;
                setScrollTop(0);
              }}
              className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-xs outline-none"
              title="Filter duplicates by Month"
            >
              <option value="all">All Months</option>
              {monthOptions.map(([ym, cnt]) => (
                <option key={ym} value={ym}>
                  {formatMonthLabel(ym)} ({cnt})
                </option>
              ))}
            </select>

            {(folderFilter !== "all" || yearFilter !== "all" || monthFilter !== "all") && (
              <button
                onClick={() => {
                  setFolderFilter("all");
                  setYearFilter("all");
                  setMonthFilter("all");
                }}
                className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)]"
              >
                Reset Filters
              </button>
            )}

            <div className="ml-auto flex items-center gap-1.5">
              <button
                disabled={filteredGroups.length === 0}
                onClick={selectAllFiltered}
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] disabled:opacity-40 text-[11px] font-medium flex items-center gap-1"
              >
                <CheckSquare className="w-3.5 h-3.5 text-blue-400" />
                Select {folderFilter !== "all" || yearFilter !== "all" || monthFilter !== "all" ? "Filtered" : "All"} (
                {filteredGroups.length.toLocaleString()})
              </button>
            </div>
          </div>
        </div>

        {/* Virtualized Thumbnail Grid (Renders ONLY visible ~30-50 tiles at 60-144 FPS!) */}
        {filteredGroups.length === 0 ? (
          <div className="flex-1 flex items-center justify-center p-8 text-sm text-[var(--text-secondary)]">
            {allGroups.length === 0
              ? "No duplicate images detected in your library."
              : "No duplicates match the selected Folder / Year / Month filter."}
          </div>
        ) : (
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey) return;
              const target = e.target as HTMLElement | null;
              if (!target) return;
              if (target.closest(".duplicate-tile, button, input, select, textarea, a, [role='button']")) return;
              clearSelection();
            }}
            className="flex-1 overflow-y-auto px-4 py-4"
            style={{ willChange: "scroll-position" }}
          >
            <div style={{ position: "relative", height: `${totalHeight}px`, width: "100%" }}>
              {Array.from({ length: Math.max(0, endRow - startRow) }).map((_, offset) => {
                const rowIdx = startRow + offset;
                const slice = filteredGroups.slice(rowIdx * cols, (rowIdx + 1) * cols);
                return (
                  <div
                    key={rowIdx}
                    style={{
                      position: "absolute",
                      top: `${rowIdx * rowHeight}px`,
                      left: 0,
                      right: 0,
                      height: `${tileSize}px`,
                      gap: `${GAP}px`,
                    }}
                    className="flex items-start"
                  >
                    {slice.map((g) => {
                      const isSelected = selectedHashes.has(g.hash);
                      const isActive = activeHash === g.hash;
                      const isVideo = g.cover.mediaType === "video";
                      return (
                        <div
                          key={g.hash}
                          onClick={(e) => handleTileClick(g, e)}
                          onDoubleClick={() => onOpenAsset(g.cover)}
                          onContextMenu={(e) => onContextMenuAsset?.(g.cover, e)}
                          style={{ width: `${tileSize}px`, height: `${tileSize}px` }}
                          className={`duplicate-tile group relative shrink-0 rounded-lg overflow-hidden bg-[var(--bg-elevated)] cursor-pointer border-2 transition ${
                            isActive
                              ? "border-blue-400 ring-2 ring-blue-500/35"
                              : isSelected
                              ? "border-blue-500/80"
                              : "border-transparent hover:border-white/25"
                          }`}
                        >
                          {!isVideo ? (
                            <img
                              src={getAssetMediaUrl(g.cover, "thumb")}
                              alt=""
                              decoding="async"
                              draggable={false}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center text-[var(--text-muted)] text-[10px]">
                              <ImageIcon className="w-5 h-5 mb-1 opacity-60" />
                              VIDEO
                            </div>
                          )}

                          {/* Individual Selection Checkbox (Top-Left) */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelectHash(g.hash, e);
                            }}
                            title={isSelected ? "Deselect" : "Select for Keep One Copy"}
                            className={`absolute top-1.5 left-1.5 w-6 h-6 rounded-md flex items-center justify-center transition ${
                              isSelected
                                ? "bg-blue-600 text-white shadow"
                                : "bg-black/55 text-white/75 opacity-0 group-hover:opacity-100 hover:bg-black/80"
                            }`}
                          >
                            {isSelected ? <Check className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                          </button>

                          {/* Duplicate Count Badge (Top-Right) */}
                          <span
                            title={`${g.count} identical copies (${formatBytes(g.reclaimableBytes)} reclaimable)`}
                            className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-black/80 border border-white/15 text-amber-300 text-[11px] font-bold flex items-center gap-1 shadow"
                          >
                            <Copy className="w-3 h-3" />
                            {g.count}
                          </span>

                          {/* Online Backup Complete Indicator (Bottom-Left) */}
                          {g.members.some((m) => m.backupStatus === "cloud") && (
                            <span
                              title="Online backup complete"
                              className="absolute bottom-1.5 left-1.5 p-1 rounded-md bg-black/75 border border-emerald-400/45 text-emerald-400 shadow flex items-center justify-center"
                            >
                              <CloudBackedUpIcon className="w-3.5 h-3.5" />
                            </span>
                          )}

                          {/* Subtle Hover Filename */}
                          <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-100 absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/85 via-black/50 to-transparent text-white text-[10px] truncate">
                            {g.cover.fileName}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* RIGHT-HAND DUPLICATE DETAILS SIDEBAR (Displayed on clicking a duplicate thumbnail) */}
      {activeGroup && (
        <aside className="w-96 shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-panel)] flex flex-col h-full overflow-hidden">
          <div className="h-11 px-3.5 flex items-center justify-between border-b border-[var(--border-subtle)]">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
              <Copy className="w-3.5 h-3.5 text-amber-400" />
              Duplicate Info ({activeGroup.count} copies)
            </span>
            <button
              onClick={() => setActiveHash(null)}
              title="Close Duplicate Sidebar"
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
            {/* Preview & Summary */}
            <div className="space-y-2">
              <div className="aspect-[3/2] w-full rounded-lg overflow-hidden bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                <img
                  key={activeGroup.cover.id}
                  src={getAssetMediaUrl(activeGroup.cover, "thumb")}
                  alt={activeGroup.cover.fileName}
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="font-semibold text-sm truncate" title={activeGroup.cover.fileName}>
                {activeGroup.cover.fileName}
              </div>
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span>
                  {activeGroup.cover.width > 0 && activeGroup.cover.height > 0
                    ? `${activeGroup.cover.width} × ${activeGroup.cover.height} · `
                    : ""}
                  {formatBytes(activeGroup.cover.fileSizeBytes)} each
                </span>
                <span className="text-amber-300 font-medium">
                  {formatBytes(activeGroup.reclaimableBytes)} reclaimable
                </span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {new Date(activeGroup.cover.effectiveDate).toLocaleString()}
              </div>
            </div>

            {/* Quick Actions for This Duplicate Group */}
            <div className="flex gap-2">
              <button
                onClick={() => toggleSelectHash(activeGroup.hash)}
                className={`flex-1 py-1.5 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 ${
                  selectedHashes.has(activeGroup.hash)
                    ? "bg-blue-600/20 border-blue-500/50 text-blue-300"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-white"
                }`}
              >
                {selectedHashes.has(activeGroup.hash) ? (
                  <>
                    <Check className="w-3.5 h-3.5" /> Selected
                  </>
                ) : (
                  <>
                    <Square className="w-3.5 h-3.5" /> Select
                  </>
                )}
              </button>
              <button
                onClick={() => handleKeepOneForGroup(activeGroup)}
                className="flex-1 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> Keep One Copy
              </button>
            </div>

            {/* List of All Duplicate Copies (Choose Which Copy to Keep + Reveal Folder) */}
            <div className="space-y-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                All Copies ({activeGroup.count}) — Choose Which Copy to Keep
              </div>
              <div className="space-y-2">
                {activeGroup.members.map((copy) => {
                  const isKept = getKeptAssetId(activeGroup) === copy.id;
                  const dir = getParentDir(normalizePath(copy.filePath));
                  return (
                    <div
                      key={copy.id}
                      className={`p-2.5 rounded-lg border space-y-1.5 ${
                        isKept
                          ? "bg-emerald-500/10 border-emerald-500/40"
                          : "bg-[var(--bg-elevated)] border-[var(--border-subtle)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold truncate" title={copy.fileName}>
                          {copy.fileName}
                        </span>
                        <button
                          onClick={() =>
                            setKeepOverrideByHash((prev) => ({
                              ...prev,
                              [activeGroup.hash]: copy.id,
                            }))
                          }
                          className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-bold transition ${
                            isKept
                              ? "bg-emerald-600 text-white"
                              : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-white border border-[var(--border-subtle)]"
                          }`}
                        >
                          {isKept ? "Keeping" : "Keep This"}
                        </button>
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)] break-all" title={copy.filePath}>
                        {dir}
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] pt-0.5">
                        <span className="flex items-center gap-1.5">
                          <span>{new Date(copy.effectiveDate).toLocaleDateString()}</span>
                          {copy.backupStatus === "cloud" && (
                            <span
                              title={
                                copy.backupProvider
                                  ? `Backed up to ${backupProviderLabel(copy.backupProvider)}`
                                  : "Online backup complete"
                              }
                              className="inline-flex items-center gap-0.5 text-emerald-400 font-medium"
                            >
                              <CloudBackedUpIcon className="w-3 h-3" /> Backed up
                            </span>
                          )}
                        </span>
                        <button
                          onClick={() => onReveal(copy.id)}
                          className="text-blue-400 hover:underline flex items-center gap-1"
                        >
                          <FolderOpen className="w-3 h-3" /> Reveal
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
};
