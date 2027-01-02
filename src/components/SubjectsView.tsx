import React, { useMemo } from "react";
import {
  AlertCircle,
  Bird,
  CheckCircle2,
  Cpu,
  Mountain,
  Pause,
  PawPrint,
  Play,
  RefreshCw,
  RotateCw,
  ScanSearch,
  Sparkles,
  Square,
  Users,
} from "lucide-react";
import { Asset, GridLayout, SubjectCategory, SubjectDetectionProgress } from "../types";
import { getAssetMediaUrl } from "../lib/api";
import { SUBJECT_CATEGORIES, subjectCategoryLabel } from "../lib/subjectBurstSampler";
import { DayGroup, VirtualizedTimeline, VirtualizedTimelineHandle } from "./VirtualizedTimeline";

export type SubjectFilterValue = SubjectCategory | "all" | "unclassified";

export const SUBJECT_CATEGORY_META: Record<
  SubjectCategory,
  {
    label: string;
    icon: React.FC<{ className?: string }>;
    accentText: string;
    accentBg: string;
    accentBorder: string;
    gradient: string;
    pillActive: string;
  }
> = {
  birds: {
    label: "Birds",
    icon: Bird,
    accentText: "text-sky-400",
    accentBg: "bg-sky-500/15",
    accentBorder: "border-sky-500/50",
    gradient: "from-sky-950/70 via-sky-900/30 to-slate-900/60",
    pillActive: "bg-sky-600/20 border-sky-500/60 text-sky-300",
  },
  animals: {
    label: "Animals",
    icon: PawPrint,
    accentText: "text-amber-400",
    accentBg: "bg-amber-500/15",
    accentBorder: "border-amber-500/50",
    gradient: "from-amber-950/70 via-orange-900/30 to-slate-900/60",
    pillActive: "bg-amber-600/20 border-amber-500/60 text-amber-300",
  },
  people: {
    label: "People",
    icon: Users,
    accentText: "text-rose-400",
    accentBg: "bg-rose-500/15",
    accentBorder: "border-rose-500/50",
    gradient: "from-rose-950/70 via-pink-900/30 to-slate-900/60",
    pillActive: "bg-rose-600/20 border-rose-500/60 text-rose-300",
  },
  landscape: {
    label: "Landscape",
    icon: Mountain,
    accentText: "text-emerald-400",
    accentBg: "bg-emerald-500/15",
    accentBorder: "border-emerald-500/50",
    gradient: "from-emerald-950/70 via-teal-900/30 to-slate-900/60",
    pillActive: "bg-emerald-600/20 border-emerald-500/60 text-emerald-300",
  },
};

interface SubjectsViewProps {
  /** All active library assets (for category cards, cover thumbnails, and summary counts) */
  allAssets: Asset[];
  /** Filtered & burst-collapsed assets currently visible in the selected Subject view */
  visibleAssets: Asset[];
  dayGroups: DayGroup[];
  activeCategory: SubjectFilterValue;
  onSelectCategory: (cat: SubjectFilterValue) => void;
  progress: SubjectDetectionProgress;
  isDetecting: boolean;
  unclassifiedPhotoCount: number;
  onRunDetection: (options?: { forceReanalyze?: boolean }) => void;
  onPauseDetection: () => void;
  onResumeDetection: () => void;
  onStopDetection: () => void;
  gridLayout: GridLayout;
  thumbSize: number;
  selectedIdSet: Set<string>;
  backingUpIdSet: Set<string>;
  anchorAssetId: string | null;
  layoutTrigger: unknown;
  groupBursts: boolean;
  timelineRef: React.RefObject<VirtualizedTimelineHandle | null>;
  onTileClick: (asset: Asset, e: React.MouseEvent) => void;
  onTileDoubleClick: (asset: Asset) => void;
  onTileContextMenu: (asset: Asset, e: React.MouseEvent) => void;
  onBackgroundClick: (e: React.MouseEvent) => void;
}

export const SubjectsView: React.FC<SubjectsViewProps> = ({
  allAssets,
  visibleAssets,
  dayGroups,
  activeCategory,
  onSelectCategory,
  progress,
  isDetecting,
  unclassifiedPhotoCount,
  onRunDetection,
  onPauseDetection,
  onResumeDetection,
  onStopDetection,
  gridLayout,
  thumbSize,
  selectedIdSet,
  backingUpIdSet,
  anchorAssetId,
  layoutTrigger,
  groupBursts,
  timelineRef,
  onTileClick,
  onTileDoubleClick,
  onTileContextMenu,
  onBackgroundClick,
}) => {
  // Single pass over active images for category counts & highest-confidence cover thumbnails
  const summary = useMemo(() => {
    const counts: Record<SubjectCategory, number> = {
      birds: 0,
      animals: 0,
      people: 0,
      landscape: 0,
    };
    const covers: Record<SubjectCategory, { asset: Asset; score: number } | null> = {
      birds: null,
      animals: null,
      people: null,
      landscape: null,
    };
    let totalImages = 0;
    let classifiedImages = 0;

    for (const a of allAssets) {
      if (a.isTrashed || a.mediaType === "video") continue;
      totalImages++;
      const cat = a.subjectCategory;
      if (cat && cat in counts) {
        counts[cat]++;
        classifiedImages++;
        const score = (a.subjectConfidence ?? 0.5) + (a.isFavorite ? 0.15 : 0) + (a.qualityTier === "hi" ? 0.1 : 0);
        const prev = covers[cat];
        if (!prev || score > prev.score) {
          covers[cat] = { asset: a, score };
        }
      }
    }

    return {
      counts,
      covers,
      totalImages,
      classifiedImages,
      unclassified: Math.max(0, totalImages - classifiedImages),
    };
  }, [allAssets]);

  const progressPct = useMemo(() => {
    if (progress.phase === "downloading" || progress.phase === "loading") {
      return Math.max(2, Math.min(99, progress.downloadPercent));
    }
    if (progress.totalBursts > 0) {
      return Math.min(100, Math.round((progress.processedBursts / progress.totalBursts) * 100));
    }
    if (summary.totalImages > 0) {
      return Math.min(100, Math.round((summary.classifiedImages / summary.totalImages) * 100));
    }
    return 0;
  }, [progress, summary]);

  const isDownloadingOrLoading = progress.phase === "downloading" || progress.phase === "loading";
  const isPaused = progress.phase === "paused";
  const isRunning = progress.phase === "running";
  const isError = progress.phase === "error";

  const topSlot = (
    <div className="space-y-4">
      {/* Header & Explicit Detection Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <ScanSearch className="w-5 h-5 text-blue-400" />
            <span>Subjects</span>
            {activeCategory !== "all" && (
              <>
                <span className="text-[var(--text-muted)] font-normal">/</span>
                <span
                  className={
                    activeCategory === "unclassified"
                      ? "text-[var(--text-secondary)]"
                      : SUBJECT_CATEGORY_META[activeCategory].accentText
                  }
                >
                  {activeCategory === "unclassified" ? "Unclassified" : SUBJECT_CATEGORY_META[activeCategory].label}
                </span>
              </>
            )}
          </h2>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Local CLIP ML model classifies photos into Birds, Animals, People &amp; Landscape — sampling 1 image per
            continuous 60-second burst for speed.
          </p>
        </div>

        {/* Explicit Run / Re-detect / Pause / Stop Buttons */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {isDetecting ? (
            <>
              {isPaused ? (
                <button
                  type="button"
                  onClick={onResumeDetection}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center gap-1.5 transition"
                >
                  <Play className="w-3.5 h-3.5" /> Resume Detection
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onPauseDetection}
                  className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium flex items-center gap-1.5 transition"
                >
                  <Pause className="w-3.5 h-3.5 text-amber-400" /> Pause
                </button>
              )}
              <button
                type="button"
                onClick={onStopDetection}
                className="px-3 py-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 border border-rose-500/40 text-rose-300 font-medium flex items-center gap-1.5 transition"
              >
                <Square className="w-3 h-3 fill-current" /> Stop
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={summary.totalImages === 0}
                onClick={() => onRunDetection({ forceReanalyze: unclassifiedPhotoCount === 0 })}
                className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 shadow-sm transition"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {unclassifiedPhotoCount > 0
                  ? `Run Detection (${unclassifiedPhotoCount.toLocaleString()} new)`
                  : "Run Detection"}
              </button>
              {summary.classifiedImages > 0 && unclassifiedPhotoCount > 0 && (
                <button
                  type="button"
                  onClick={() => onRunDetection({ forceReanalyze: true })}
                  title="Re-classify all 60-second bursts across the entire library (keeps manual overrides)"
                  className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium flex items-center gap-1.5 transition"
                >
                  <RotateCw className="w-3.5 h-3.5" /> Re-detect All
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Live ML Detection Progress & Status Banner */}
      <div
        className={`p-3.5 rounded-xl border text-xs space-y-2 ${
          isError
            ? "bg-rose-500/10 border-rose-500/40"
            : isDetecting
            ? "bg-blue-600/10 border-blue-500/40"
            : "bg-[var(--bg-panel)] border-[var(--border-subtle)]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isError ? (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : isDetecting && !isPaused ? (
              <RefreshCw className="w-4 h-4 text-blue-400 animate-spin shrink-0" />
            ) : isPaused ? (
              <Pause className="w-4 h-4 text-amber-400 shrink-0" />
            ) : (
              <CheckCircle2
                className={`w-4 h-4 shrink-0 ${
                  summary.unclassified === 0 && summary.totalImages > 0 ? "text-emerald-400" : "text-blue-400"
                }`}
              />
            )}
            <span className="font-semibold truncate">
              {isError
                ? "Subject Detection Error"
                : isDownloadingOrLoading
                ? progress.phase === "downloading"
                  ? `Downloading CLIP ML Model (${progress.downloadPercent}%)...`
                  : "Loading CLIP ViT-B/32 Model..."
                : isPaused
                ? progress.pausedReason || "Subject Detection Paused"
                : isRunning
                ? progress.mode === "passive"
                  ? "Passively Detecting Subjects in Background..."
                  : "Detecting Photo Subjects..."
                : summary.totalImages === 0
                ? "No photos in library yet"
                : summary.unclassified === 0
                ? `All ${summary.classifiedImages.toLocaleString()} photos classified`
                : `${summary.classifiedImages.toLocaleString()} of ${summary.totalImages.toLocaleString()} photos classified (${summary.unclassified.toLocaleString()} pending)`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)] shrink-0">
            {isDetecting && progress.totalBursts > 0 && (
              <span className="font-mono text-blue-300 font-semibold">
                {progress.processedBursts.toLocaleString()}/{progress.totalBursts.toLocaleString()} bursts ({progressPct}
                %)
              </span>
            )}
            {progress.burstSavingsCount > 0 && isDetecting && (
              <span
                className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 font-medium"
                title="Images classified automatically by sampling 1 representative photo per continuous 60-second burst"
              >
                60s burst skip: {progress.burstSavingsCount.toLocaleString()} saved
              </span>
            )}
            <span className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)] flex items-center gap-1">
              <Cpu className="w-3 h-3" />
              CLIP ViT-B/32{progress.backend ? ` · ${progress.backend.toUpperCase()}` : ""}
            </span>
          </div>
        </div>

        {(isDetecting || (summary.totalImages > 0 && summary.classifiedImages > 0 && summary.unclassified > 0)) && (
          <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                isPaused
                  ? "bg-amber-500"
                  : isDownloadingOrLoading
                  ? "bg-gradient-to-r from-indigo-500 to-blue-400"
                  : "bg-gradient-to-r from-blue-500 to-emerald-400"
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}

        {isError && progress.error && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-rose-300">
            <span>{progress.error}</span>
            <button
              type="button"
              onClick={() => onRunDetection({ forceReanalyze: false })}
              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {isDetecting && !isError && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <span className="truncate">
              {isDownloadingOrLoading
                ? progress.downloadFile
                  ? `Fetching ${progress.downloadFile} (cached locally after first run)`
                  : "Initializing neural network weights..."
                : progress.currentFile
                ? `Sampling burst frame: ${progress.currentFile}${
                    progress.currentCategory ? ` → ${subjectCategoryLabel(progress.currentCategory)}` : ""
                  }`
                : "Processing 60-second bursts..."}
            </span>
            <span className="shrink-0 font-mono">
              {progress.classifiedImages.toLocaleString()} / {progress.totalImages.toLocaleString()} photos
            </span>
          </div>
        )}
      </div>

      {/* 4 Subject Category Cards: Birds, Animals, People, Landscape */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {SUBJECT_CATEGORIES.map((catInfo) => {
          const meta = SUBJECT_CATEGORY_META[catInfo.id];
          const Icon = meta.icon;
          const count = summary.counts[catInfo.id];
          const cover = summary.covers[catInfo.id]?.asset || null;
          const isSelected = activeCategory === catInfo.id;
          const pct =
            summary.classifiedImages > 0 ? Math.round((count / summary.classifiedImages) * 100) : 0;

          return (
            <button
              key={catInfo.id}
              type="button"
              onClick={() => onSelectCategory(isSelected ? "all" : catInfo.id)}
              className={`group text-left rounded-2xl overflow-hidden border transition flex flex-col bg-[var(--bg-panel)] ${
                isSelected
                  ? `${meta.accentBorder} ring-2 ring-blue-500/30 shadow-lg`
                  : "border-[var(--border-subtle)] hover:border-blue-400/50"
              }`}
            >
              <div className={`h-32 w-full relative overflow-hidden bg-gradient-to-br ${meta.gradient}`}>
                {cover ? (
                  <img
                    src={getAssetMediaUrl(cover, "thumb")}
                    alt={catInfo.label}
                    decoding="async"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <Icon className={`w-10 h-10 ${meta.accentText} opacity-50`} />
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
                <div className="absolute top-2.5 left-2.5">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold backdrop-blur-md bg-black/55 border border-white/15 flex items-center gap-1 ${meta.accentText}`}
                  >
                    <Icon className="w-3 h-3" />
                    {catInfo.label}
                  </span>
                </div>
                <div className="absolute bottom-2.5 left-3 right-3 flex items-end justify-between text-white">
                  <div className="text-xl font-bold leading-none">{count.toLocaleString()}</div>
                  <div className="text-[10px] text-white/80 font-medium">
                    {summary.classifiedImages > 0 ? `${pct}%` : "0%"}
                  </div>
                </div>
              </div>
              <div className="px-3 py-2.5 space-y-0.5">
                <div className="text-xs font-semibold flex items-center justify-between">
                  <span>{catInfo.label}</span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {isSelected ? "Viewing" : "Open →"}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">{catInfo.description}</div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Filter Bar & View Count */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectCategory("all")}
            className={`px-2.5 py-1 rounded-full border font-medium transition ${
              activeCategory === "all"
                ? "bg-blue-600/20 border-blue-500/60 text-blue-300"
                : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            All Classified ({summary.classifiedImages.toLocaleString()})
          </button>

          {SUBJECT_CATEGORIES.map((c) => {
            const meta = SUBJECT_CATEGORY_META[c.id];
            const Icon = meta.icon;
            const active = activeCategory === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCategory(c.id)}
                className={`px-2.5 py-1 rounded-full border font-medium flex items-center gap-1 transition ${
                  active
                    ? meta.pillActive
                    : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="w-3 h-3" />
                {c.label} ({summary.counts[c.id].toLocaleString()})
              </button>
            );
          })}

          {summary.unclassified > 0 && (
            <button
              type="button"
              onClick={() => onSelectCategory("unclassified")}
              className={`px-2.5 py-1 rounded-full border font-medium transition ${
                activeCategory === "unclassified"
                  ? "bg-zinc-600/30 border-zinc-400/60 text-zinc-200"
                  : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              Unclassified ({summary.unclassified.toLocaleString()})
            </button>
          )}
        </div>

        <span className="text-[var(--text-muted)]">{visibleAssets.length.toLocaleString()} items in view</span>
      </div>

      {/* Clean Empty State inside the grid area when no photos match */}
      {visibleAssets.length === 0 && (
        <div className="p-10 rounded-2xl border border-dashed border-[var(--border-subtle)] text-center space-y-2 text-xs text-[var(--text-secondary)]">
          <div className="font-semibold text-sm text-[var(--text-primary)]">
            {summary.totalImages === 0
              ? "Add a photo folder to start classifying subjects."
              : activeCategory === "all" && summary.classifiedImages === 0
              ? isDetecting
                ? "Detecting subjects in the background — photos will appear here as bursts complete."
                : "No photos classified yet."
              : activeCategory === "unclassified"
              ? "Every photo in your library has been classified!"
              : `No ${subjectCategoryLabel(activeCategory)} photos found yet.`}
          </div>
          {summary.totalImages > 0 && !isDetecting && summary.unclassified > 0 && activeCategory !== "unclassified" && (
            <button
              type="button"
              onClick={() => onRunDetection({ forceReanalyze: false })}
              className="mt-2 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold inline-flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" /> Run Subject Detection Now
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex-1 flex min-h-0 relative">
      <VirtualizedTimeline
        ref={timelineRef}
        dayGroups={dayGroups}
        gridLayout={gridLayout}
        thumbSize={thumbSize}
        selectedIdSet={selectedIdSet}
        backingUpIdSet={backingUpIdSet}
        anchorAssetId={anchorAssetId}
        layoutTrigger={layoutTrigger}
        groupBursts={groupBursts}
        showQualityBadges={false}
        onTileClick={onTileClick}
        onTileDoubleClick={onTileDoubleClick}
        onTileContextMenu={onTileContextMenu}
        onBackgroundClick={onBackgroundClick}
        topSlot={topSlot}
      />
    </div>
  );
};
