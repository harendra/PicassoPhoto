import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Asset, GridLayout } from "../types";
import { PhotoTile } from "./PhotoTile";

export interface DayGroup {
  dayKey: string;
  year: string;
  label: string;
  items: Asset[];
}

export interface VisibleDateInfo {
  year: string;
  monthNum: string;
  monthLabel: string;
}

const MONTH_ABBR = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface VirtualizedTimelineHandle {
  scrollToYear: (year: string) => void;
  scrollToDay: (dayKey: string) => boolean;
  scrollToTop: () => void;
  scrollToAsset: (assetId: string) => void;
}

interface VirtualizedTimelineProps {
  dayGroups: DayGroup[];
  gridLayout: GridLayout;
  thumbSize: number;
  selectedIdSet: Set<string>;
  backingUpIdSet?: Set<string>;
  anchorAssetId?: string | null;
  highlightedDayKey?: string | null;
  layoutTrigger?: unknown;
  groupBursts: boolean;
  showQualityBadges: boolean;
  topSlot?: React.ReactNode;
  onTileClick: (asset: Asset, e: React.MouseEvent) => void;
  onTileDoubleClick: (asset: Asset) => void;
  onTileContextMenu?: (asset: Asset, e: React.MouseEvent) => void;
  onBackgroundClick?: (e: React.MouseEvent) => void;
  onVisibleDateChange?: (info: VisibleDateInfo | null) => void;
}

type VirtualRow =
  | {
      kind: "header";
      key: string;
      dayKey: string;
      year: string;
      monthNum: string;
      monthLabel: string;
      label: string;
      count: number;
      top: number;
      height: number;
    }
  | {
      kind: "photos";
      key: string;
      year: string;
      monthNum: string;
      monthLabel: string;
      items: Array<{ asset: Asset; width: number; height: number }>;
      top: number;
      height: number;
    };

const GAP = 6;
const HEADER_HEIGHT = 40;
const OVERSCAN_PX = 900;

/**
 * True Virtualized Timeline Row Engine:
 * Only ~30–60 PhotoTile DOM nodes exist at any instant — whether the library has 500 or 250,000 photos.
 * Delivers locked 60–144 FPS scrolling, instant thumbnail-slider resizing, and O(1) Year Scroller jumps.
 */
export const VirtualizedTimeline = React.forwardRef<VirtualizedTimelineHandle, VirtualizedTimelineProps>(
  (
    {
      dayGroups,
      gridLayout,
      thumbSize,
      selectedIdSet,
      backingUpIdSet,
      anchorAssetId,
      highlightedDayKey,
      layoutTrigger,
      groupBursts,
      showQualityBadges,
      topSlot,
      onTileClick,
      onTileDoubleClick,
      onTileContextMenu,
      onBackgroundClick,
      onVisibleDateChange,
    },
    ref
  ) => {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const contentRef = useRef<HTMLDivElement | null>(null);
    const [viewport, setViewport] = useState({ width: 1000, height: 700 });
    const [scrollTop, setScrollTop] = useState(0);
    const liveScrollTopRef = useRef<number>(0);
    const rafRef = useRef<number | null>(null);
    const pointerDownOnBackgroundRef = useRef<boolean>(false);
    const lastReportedDateRef = useRef<string>("");
    const anchorAssetIdRef = useRef<string | null | undefined>(anchorAssetId);
    anchorAssetIdRef.current = anchorAssetId;
    const prevLayoutRef = useRef<{
      dayGroups: DayGroup[];
      width: number;
      thumbSize: number;
      gridLayout: GridLayout;
      rows: VirtualRow[];
      assetOffsets: Map<string, { top: number; height: number }>;
      topSlotOffset: number;
      viewportHeight: number;
    } | null>(null);

    // Measure immediately before paint when a known layout toggle (like opening/closing the sidebar) occurs
    useLayoutEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const nextW = Math.max(320, el.clientWidth - 40);
      const nextH = Math.max(300, el.clientHeight);
      setViewport((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
    }, [layoutTrigger]);

    // Track scroll container dimensions cleanly with resize debounce so fullscreen transitions
    // don't repeatedly recompute 60k+ layout rows mid-animation
    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      let resizeTimer: number | null = null;
      const applySize = () => {
        const nextW = Math.max(320, el.clientWidth - 40);
        const nextH = Math.max(300, el.clientHeight);
        setViewport((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
      };
      applySize();
      const ro = new ResizeObserver(() => {
        if (resizeTimer != null) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(applySize, 120);
      });
      ro.observe(el);
      return () => {
        if (resizeTimer != null) window.clearTimeout(resizeTimer);
        ro.disconnect();
      };
    }, []);

    // Precompute virtual rows, year/day-offset maps & O(1) asset-offset map whenever layout, width, or groups change
    const { rows, totalHeight, yearOffsets, dayOffsets, assetOffsets } = useMemo(() => {
      const built: VirtualRow[] = [];
      const yOffsets = new Map<string, number>();
      const dOffsets = new Map<string, number>();
      const aOffsets = new Map<string, { top: number; height: number }>();
      const containerW = viewport.width;
      let y = 0;

      for (const grp of dayGroups) {
        const monthNum = grp.dayKey.slice(5, 7);
        const monthIdx = parseInt(monthNum, 10);
        const monthLabel = MONTH_ABBR[monthIdx] || monthNum;
        if (!yOffsets.has(grp.year)) {
          yOffsets.set(grp.year, y);
        }
        dOffsets.set(grp.dayKey, y);
        built.push({
          kind: "header",
          key: `hdr-${grp.dayKey}`,
          dayKey: grp.dayKey,
          year: grp.year,
          monthNum,
          monthLabel,
          label: grp.label,
          count: grp.items.length,
          top: y,
          height: HEADER_HEIGHT,
        });
        y += HEADER_HEIGHT;

        if (gridLayout === "square") {
          const cols = Math.max(2, Math.floor((containerW + GAP) / (thumbSize + GAP)));
          const tileW = Math.floor((containerW - GAP * (cols - 1)) / cols);
          for (let i = 0; i < grp.items.length; i += cols) {
            const slice = grp.items.slice(i, i + cols);
            for (const asset of slice) {
              aOffsets.set(asset.id, { top: y, height: tileW });
            }
            built.push({
              kind: "photos",
              key: `sq-${grp.dayKey}-${i}`,
              year: grp.year,
              monthNum,
              monthLabel,
              items: slice.map((asset) => ({ asset, width: tileW, height: tileW })),
              top: y,
              height: tileW + GAP,
            });
            y += tileW + GAP;
          }
        } else {
          // Justified edge-to-edge aspect-ratio rows (classic Picasa / Google Photos look)
          const targetRowH = Math.round(thumbSize * 0.78);
          let rowItems: Array<{ asset: Asset; ratio: number }> = [];
          let rowRatioSum = 0;

          const flushRow = (isLastRow: boolean, rowIdx: number) => {
            if (rowItems.length === 0) return;
            const availW = containerW - GAP * (rowItems.length - 1);
            const rawH = availW / Math.max(0.5, rowRatioSum);
            // Keep incomplete last row at target height instead of stretching 1 photo giant
            const rowH = isLastRow ? Math.min(targetRowH, rawH) : Math.max(90, Math.min(targetRowH * 1.45, rawH));
            const roundedH = Math.round(rowH);
            for (const { asset } of rowItems) {
              aOffsets.set(asset.id, { top: y, height: roundedH });
            }
            built.push({
              kind: "photos",
              key: `jf-${grp.dayKey}-${rowIdx}`,
              year: grp.year,
              monthNum,
              monthLabel,
              items: rowItems.map(({ asset, ratio }) => ({
                asset,
                width: Math.max(56, Math.round(roundedH * ratio)),
                height: roundedH,
              })),
              top: y,
              height: roundedH + GAP,
            });
            y += roundedH + GAP;
            rowItems = [];
            rowRatioSum = 0;
          };

          let rowIdx = 0;
          for (const asset of grp.items) {
            const rawRatio = asset.width && asset.height ? asset.width / asset.height : 1.5;
            const ratio = Math.max(0.55, Math.min(2.4, rawRatio));
            rowItems.push({ asset, ratio });
            rowRatioSum += ratio;
            const estWidth = rowRatioSum * targetRowH + GAP * (rowItems.length - 1);
            if (estWidth >= containerW) {
              flushRow(false, rowIdx++);
            }
          }
          flushRow(true, rowIdx);
        }

        y += 14; // spacing between days
      }

      return { rows: built, totalHeight: y, yearOffsets: yOffsets, dayOffsets: dOffsets, assetOffsets: aOffsets };
    }, [dayGroups, gridLayout, thumbSize, viewport.width]);

    // Synchronously anchor scroll position before paint whenever geometry reflows
    // (opening/closing Photo Info sidebar, resizing window, changing thumbnail size or grid layout)
    // so the clicked/visible photo stays right in view instead of jumping to another part of the library.
    useLayoutEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const newTopSlotOffset = contentRef.current?.offsetTop || 0;
      const prev = prevLayoutRef.current;

      if (
        prev &&
        prev.dayGroups === dayGroups &&
        (prev.width !== viewport.width || prev.thumbSize !== thumbSize || prev.gridLayout !== gridLayout)
      ) {
        const prevScroll = liveScrollTopRef.current;
        const curViewportH = el.clientHeight || viewport.height;
        let nextScrollTop: number | null = null;

        // Priority 1: Keep the clicked/selected photo pinned at its exact viewport vertical offset
        const preferredId = anchorAssetIdRef.current;
        if (preferredId) {
          const prevPos = prev.assetOffsets.get(preferredId);
          const nextPos = assetOffsets.get(preferredId);
          if (prevPos && nextPos) {
            const prevOffsetInView = prev.topSlotOffset + prevPos.top - prevScroll;
            const wasInView =
              prevOffsetInView + prevPos.height >= -24 && prevOffsetInView <= prev.viewportHeight + 24;
            if (wasInView) {
              const maxOffset = Math.max(8, curViewportH - nextPos.height - 8);
              const targetOffset = Math.max(8, Math.min(prevOffsetInView, maxOffset));
              nextScrollTop = Math.max(0, Math.round(newTopSlotOffset + nextPos.top - targetOffset));
            }
          }
        }

        // Priority 2: Otherwise anchor to the first visible photo at the top of the viewport
        if (nextScrollTop === null && prevScroll > 0 && prev.rows.length > 0) {
          const prevRel = Math.max(0, prevScroll - prev.topSlotOffset);
          let a = 0;
          let b = prev.rows.length - 1;
          while (a < b) {
            const m = (a + b) >> 1;
            if (prev.rows[m].top + prev.rows[m].height < prevRel) a = m + 1;
            else b = m;
          }
          let anchorRow: VirtualRow | undefined = prev.rows[a];
          if (anchorRow && anchorRow.kind === "header" && a + 1 < prev.rows.length) {
            anchorRow = prev.rows[a + 1];
          }
          if (anchorRow && anchorRow.kind === "photos" && anchorRow.items.length > 0) {
            const topAssetId = anchorRow.items[0].asset.id;
            const nextPos = assetOffsets.get(topAssetId);
            if (nextPos) {
              const prevOffsetInView = prev.topSlotOffset + anchorRow.top - prevScroll;
              nextScrollTop = Math.max(0, Math.round(newTopSlotOffset + nextPos.top - prevOffsetInView));
            }
          }
        }

        if (nextScrollTop !== null) {
          el.scrollTop = nextScrollTop;
          const actualTop = el.scrollTop;
          liveScrollTopRef.current = actualTop;
          setScrollTop(actualTop);
        }
      }

      prevLayoutRef.current = {
        dayGroups,
        width: viewport.width,
        thumbSize,
        gridLayout,
        rows,
        assetOffsets,
        topSlotOffset: newTopSlotOffset,
        viewportHeight: el.clientHeight || viewport.height,
      };
    }, [rows, assetOffsets, dayGroups, viewport.width, viewport.height, thumbSize, gridLayout]);

    useImperativeHandle(
      ref,
      () => ({
        scrollToYear(year: string) {
          const offset = yearOffsets.get(year);
          if (offset != null && scrollRef.current) {
            const topSlotH = contentRef.current?.offsetTop || 0;
            const targetTop = Math.max(0, topSlotH + offset - 8);
            const distance = Math.abs(targetTop - scrollRef.current.scrollTop);
            liveScrollTopRef.current = targetTop;
            scrollRef.current.scrollTo({
              top: targetTop,
              behavior: distance > 4000 ? "auto" : "smooth",
            });
          }
        },
        scrollToDay(dayKey: string): boolean {
          const offset = dayOffsets.get(dayKey);
          const el = scrollRef.current;
          if (offset == null || !el) return false;
          const topSlotH = contentRef.current?.offsetTop || 0;
          const targetTop = Math.max(0, Math.round(topSlotH + offset - 8));
          el.scrollTop = targetTop;
          liveScrollTopRef.current = el.scrollTop;
          setScrollTop(el.scrollTop);
          return true;
        },
        scrollToTop() {
          if (scrollRef.current) {
            scrollRef.current.scrollTop = 0;
            liveScrollTopRef.current = 0;
            setScrollTop(0);
          }
        },
        scrollToAsset(assetId: string) {
          const pos = assetOffsets.get(assetId);
          const el = scrollRef.current;
          if (!pos || !el) return;
          const topSlotH = contentRef.current?.offsetTop || 0;
          const itemTop = topSlotH + pos.top;
          const itemBottom = itemTop + pos.height;
          const viewTop = el.scrollTop;
          const viewBottom = viewTop + el.clientHeight;
          // Only scroll if the asset is not already comfortably inside the viewport
          if (itemTop < viewTop + 12 || itemBottom > viewBottom - 12) {
            const targetTop = Math.max(0, Math.round(itemTop - Math.max(24, (el.clientHeight - pos.height) / 3)));
            el.scrollTop = targetTop;
            liveScrollTopRef.current = el.scrollTop;
            setScrollTop(el.scrollTop);
          }
        },
      }),
      [yearOffsets, dayOffsets, assetOffsets]
    );

    // Binary search visible row window [startIdx .. endIdx] in O(log N)
    const topSlotOffset = contentRef.current?.offsetTop || 0;
    const relScrollTop = Math.max(0, scrollTop - topSlotOffset);
    const minY = Math.max(0, relScrollTop - OVERSCAN_PX);
    const maxY = relScrollTop + viewport.height + OVERSCAN_PX;

    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].top + rows[mid].height < minY) lo = mid + 1;
      else hi = mid;
    }
    const startIdx = Math.max(0, lo);
    let endIdx = startIdx;
    while (endIdx < rows.length && rows[endIdx].top <= maxY) {
      endIdx++;
    }
    const visibleRows = rows.slice(startIdx, endIdx);

    // Report the Year & Month at the top of the current scroll viewport (O(log N), fires only on month/year change)
    useEffect(() => {
      if (!onVisibleDateChange) return;
      if (rows.length === 0) {
        if (lastReportedDateRef.current !== "") {
          lastReportedDateRef.current = "";
          onVisibleDateChange(null);
        }
        return;
      }
      const probeY = relScrollTop + 24;
      let a = 0;
      let b = rows.length - 1;
      while (a < b) {
        const m = (a + b) >> 1;
        if (rows[m].top + rows[m].height < probeY) a = m + 1;
        else b = m;
      }
      const topRow = rows[a] || rows[0];
      const sig = `${topRow.year}-${topRow.monthNum}`;
      if (sig !== lastReportedDateRef.current) {
        lastReportedDateRef.current = sig;
        onVisibleDateChange({
          year: topRow.year,
          monthNum: topRow.monthNum,
          monthLabel: topRow.monthLabel,
        });
      }
    }, [rows, relScrollTop, onVisibleDateChange]);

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

    return (
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onMouseDown={(e) => {
          const target = e.target as HTMLElement | null;
          pointerDownOnBackgroundRef.current = Boolean(
            target && !target.closest(".photo-tile, button, input, select, textarea, a, [role='button']")
          );
        }}
        onClick={(e) => {
          const startedOnBg = pointerDownOnBackgroundRef.current;
          pointerDownOnBackgroundRef.current = false;
          if (!onBackgroundClick || e.ctrlKey || e.metaKey || e.shiftKey) return;
          const target = e.target as HTMLElement | null;
          if (!target) return;
          if (target.closest(".photo-tile, button, input, select, textarea, a, [role='button']")) return;
          if (!startedOnBg) return;
          onBackgroundClick(e);
        }}
        className="flex-1 overflow-y-auto px-5 py-4"
        style={{ willChange: "scroll-position" }}
      >
        {topSlot && <div className="mb-4 space-y-4">{topSlot}</div>}

        <div ref={contentRef} style={{ position: "relative", height: `${totalHeight}px`, width: "100%" }}>
          {visibleRows.map((row) => {
            if (row.kind === "header") {
              const isHighlighted = highlightedDayKey === row.dayKey;
              return (
                <div
                  key={row.key}
                  style={{
                    position: "absolute",
                    top: `${row.top}px`,
                    left: 0,
                    right: 0,
                    height: `${row.height}px`,
                  }}
                  className={`flex items-center justify-between pt-2 pb-1 transition-colors ${
                    isHighlighted
                      ? "px-2.5 rounded-lg bg-emerald-500/15 border border-emerald-500/45 shadow-sm"
                      : ""
                  }`}
                >
                  <h3 className="text-sm font-bold tracking-tight flex items-center gap-2">
                    {isHighlighted && <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />}
                    <span>{row.label}</span>
                  </h3>
                  <span className="text-[11px] text-[var(--text-muted)]">{row.count} items</span>
                </div>
              );
            }

            return (
              <div
                key={row.key}
                style={{
                  position: "absolute",
                  top: `${row.top}px`,
                  left: 0,
                  right: 0,
                  height: `${row.height}px`,
                  gap: `${GAP}px`,
                }}
                className="flex items-start"
              >
                {row.items.map(({ asset, width, height }) => (
                  <PhotoTile
                    key={asset.id}
                    asset={asset}
                    selected={selectedIdSet.has(asset.id)}
                    isBackingUp={backingUpIdSet?.has(asset.id) ?? false}
                    width={width}
                    height={height}
                    groupBursts={groupBursts}
                    showQualityBadges={showQualityBadges}
                    onClick={onTileClick}
                    onDoubleClick={onTileDoubleClick}
                    onContextMenu={onTileContextMenu}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);
