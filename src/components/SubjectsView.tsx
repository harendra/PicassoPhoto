import React, { useMemo } from "react";
import {
  AlertCircle,
  Bird,
  CheckCircle2,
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
import type {
  Asset,
  FaceDetectionProgress,
  PersonCluster,
  QualityDetectionProgress,
  QualityTier,
  SpeciesDetectionProgress,
  SubjectCategory,
  SubjectDetectionProgress,
} from "../types";
import { SUBJECT_CATEGORIES } from "../lib/subjectBurstSampler";
import { PeopleFacesPanel } from "./PeopleFacesPanel";
import { WildlifeSpeciesPanel } from "./WildlifeSpeciesPanel";
import { QualityOverviewPanel } from "./QualityOverviewPanel";

export const SUBJECT_CATEGORY_META: Record<
  SubjectCategory,
  {
    label: string;
    icon: React.FC<{ className?: string }>;
    accentText: string;
    accentBg: string;
    accentBorder: string;
    iconRing: string;
    chipClass: string;
  }
> = {
  birds: {
    label: "Birds",
    icon: Bird,
    accentText: "text-sky-400",
    accentBg: "bg-sky-500/15",
    accentBorder: "hover:border-sky-500/60",
    iconRing: "border-sky-500/35",
    chipClass: "bg-sky-600/20 border-sky-500/45 text-sky-300",
  },
  animals: {
    label: "Animals",
    icon: PawPrint,
    accentText: "text-amber-400",
    accentBg: "bg-amber-500/15",
    accentBorder: "hover:border-amber-500/60",
    iconRing: "border-amber-500/35",
    chipClass: "bg-amber-600/20 border-amber-500/45 text-amber-300",
  },
  people: {
    label: "People",
    icon: Users,
    accentText: "text-rose-400",
    accentBg: "bg-rose-500/15",
    accentBorder: "hover:border-rose-500/60",
    iconRing: "border-rose-500/35",
    chipClass: "bg-rose-600/20 border-rose-500/45 text-rose-300",
  },
  landscape: {
    label: "Landscape",
    icon: Mountain,
    accentText: "text-emerald-400",
    accentBg: "bg-emerald-500/15",
    accentBorder: "hover:border-emerald-500/60",
    iconRing: "border-emerald-500/35",
    chipClass: "bg-emerald-600/20 border-emerald-500/45 text-emerald-300",
  },
};

interface SubjectsViewProps {
  allAssets: Asset[];
  onOpenCategoryInTimeline: (category: SubjectCategory) => void;
  onOpenSpeciesInTimeline: (speciesLabel: string, category: "birds" | "animals") => void;
  onOpenQualityInTimeline: (tier: Exclude<QualityTier, "unrated">) => void;
  onOpenPersonInTimeline: (person: PersonCluster) => void;
  progress: SubjectDetectionProgress;
  isDetecting: boolean;
  unclassifiedPhotoCount: number;
  subjectClassificationComplete: boolean;
  onRunDetection: (options?: { forceReanalyze?: boolean }) => void;
  onPauseDetection: () => void;
  onResumeDetection: () => void;
  onStopDetection: () => void;
  speciesProgress: SpeciesDetectionProgress;
  isSpeciesDetecting: boolean;
  wildlifePhotosTotal: number;
  unscannedWildlifePhotos: number;
  onRunSpeciesDetection: (options?: { forceRescan?: boolean }) => void;
  onPauseSpeciesDetection: () => void;
  onResumeSpeciesDetection: () => void;
  onStopSpeciesDetection: () => void;
  qualityProgress: QualityDetectionProgress;
  isQualityDetecting: boolean;
  qualityEligibleTotal: number;
  unscannedQualityPhotos: number;
  qualityTierCounts: { hi: number; mid: number; low: number };
  onRunQualityDetection: (options?: { forceRescan?: boolean }) => void;
  onPauseQualityDetection: () => void;
  onResumeQualityDetection: () => void;
  onStopQualityDetection: () => void;
  people: PersonCluster[];
  faceProgress: FaceDetectionProgress;
  isFaceDetecting: boolean;
  peoplePhotosTotal: number;
  unscannedPeoplePhotos: number;
  onRunFaceDetection: (options?: { forceRescan?: boolean }) => void;
  onPauseFaceDetection: () => void;
  onResumeFaceDetection: () => void;
  onStopFaceDetection: () => void;
  onRenamePerson: (personId: string, name: string) => void;
  onMergePeople: (sourcePersonId: string, targetPersonId: string) => void;
  onToggleHidePerson?: (personId: string, hidden: boolean) => void;
  onExportPeopleXmp?: () => void;
}

export const SubjectsView: React.FC<SubjectsViewProps> = ({
  allAssets,
  onOpenCategoryInTimeline,
  onOpenSpeciesInTimeline,
  onOpenQualityInTimeline,
  onOpenPersonInTimeline,
  progress,
  isDetecting,
  unclassifiedPhotoCount,
  subjectClassificationComplete,
  onRunDetection,
  onPauseDetection,
  onResumeDetection,
  onStopDetection,
  speciesProgress,
  isSpeciesDetecting,
  wildlifePhotosTotal,
  unscannedWildlifePhotos,
  onRunSpeciesDetection,
  onPauseSpeciesDetection,
  onResumeSpeciesDetection,
  onStopSpeciesDetection,
  qualityProgress,
  isQualityDetecting,
  qualityEligibleTotal,
  unscannedQualityPhotos,
  qualityTierCounts,
  onRunQualityDetection,
  onPauseQualityDetection,
  onResumeQualityDetection,
  onStopQualityDetection,
  people,
  faceProgress,
  isFaceDetecting,
  peoplePhotosTotal,
  unscannedPeoplePhotos,
  onRunFaceDetection,
  onPauseFaceDetection,
  onResumeFaceDetection,
  onStopFaceDetection,
  onRenamePerson,
  onMergePeople,
  onToggleHidePerson,
  onExportPeopleXmp,
}) => {
  const summary = useMemo(() => {
    const counts: Record<SubjectCategory, number> = {
      birds: 0,
      animals: 0,
      people: 0,
      landscape: 0,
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
      }
    }

    return {
      counts,
      totalImages,
      classifiedImages,
      unclassified: Math.max(0, totalImages - classifiedImages),
    };
  }, [allAssets]);

  const isPreparing = progress.phase === "downloading" || progress.phase === "loading";
  const isPaused = progress.phase === "paused";
  const isError = progress.phase === "error";

  // Smooth unified progress percentage (never mentions downloads or model loading)
  const progressPct = useMemo(() => {
    if (isPreparing) {
      // Gently advance up to 15% while initializing before photos start completing
      return Math.max(4, Math.min(15, Math.round(progress.downloadPercent * 0.15)));
    }
    if (progress.totalBursts > 0) {
      const runRatio = progress.processedBursts / progress.totalBursts;
      return Math.min(100, Math.max(15, Math.round(15 + runRatio * 85)));
    }
    if (summary.totalImages > 0) {
      return Math.min(100, Math.round((summary.classifiedImages / summary.totalImages) * 100));
    }
    return 0;
  }, [isPreparing, progress.downloadPercent, progress.processedBursts, progress.totalBursts, summary]);

  return (
    <div className="p-6 overflow-y-auto h-full space-y-6">
      {/* Header & Explicit Detection Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <ScanSearch className="w-5 h-5 text-blue-400" />
            <span>Subjects</span>
          </h2>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Click a category to view those photos in your Timeline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {isDetecting ? (
            <>
              {isPaused ? (
                <button
                  type="button"
                  onClick={onResumeDetection}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center gap-1.5 transition"
                >
                  <Play className="w-3.5 h-3.5" /> Resume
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
                  title="Re-detect subjects across all photos"
                  className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium flex items-center gap-1.5 transition"
                >
                  <RotateCw className="w-3.5 h-3.5" /> Re-detect All
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Simple, Non-Technical Status Strip */}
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
                ? "Subject detection paused"
                : isPaused
                ? "Subject detection paused"
                : isDetecting
                ? "Subject detection in progress"
                : summary.totalImages === 0
                ? "No photos in library yet"
                : summary.unclassified === 0
                ? `All ${summary.classifiedImages.toLocaleString()} photos categorized`
                : `${summary.classifiedImages.toLocaleString()} of ${summary.totalImages.toLocaleString()} photos categorized`}
            </span>
          </div>

          {isDetecting && !isError && (
            <span className="text-[11px] font-mono text-[var(--text-secondary)] shrink-0">
              {isPreparing
                ? `${progressPct}%`
                : `${progress.classifiedImages.toLocaleString()} / ${progress.totalImages.toLocaleString()} photos`}
            </span>
          )}
        </div>

        {(isDetecting || (summary.totalImages > 0 && summary.classifiedImages > 0 && summary.unclassified > 0)) && (
          <div className="h-1.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                isPaused ? "bg-amber-500" : "bg-gradient-to-r from-blue-500 to-emerald-400"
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
      </div>

      {/* 4 Icon + Count Category Cards (No Thumbnails — Clicking Jumps Directly to Filtered Timeline) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {SUBJECT_CATEGORIES.map((catInfo) => {
          const meta = SUBJECT_CATEGORY_META[catInfo.id];
          const Icon = meta.icon;
          const count = summary.counts[catInfo.id];

          return (
            <button
              key={catInfo.id}
              type="button"
              onClick={() => onOpenCategoryInTimeline(catInfo.id)}
              className={`group text-left p-5 rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] ${meta.accentBorder} hover:bg-[var(--bg-elevated)]/70 transition flex flex-col items-center text-center gap-3.5 cursor-pointer`}
            >
              <div
                className={`w-16 h-16 rounded-2xl ${meta.accentBg} border ${meta.iconRing} flex items-center justify-center group-hover:scale-105 transition-transform`}
              >
                <Icon className={`w-8 h-8 ${meta.accentText}`} />
              </div>

              <div className="space-y-1">
                <div className="text-base font-bold">{catInfo.label}</div>
                <div className={`text-2xl font-bold tracking-tight ${meta.accentText}`}>
                  {count.toLocaleString()}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {count === 1 ? "detected photo" : "detected photos"}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Bird & Animal Species Section (Runs After Subject Detection Completes) */}
      <WildlifeSpeciesPanel
        allAssets={allAssets}
        subjectClassificationComplete={subjectClassificationComplete}
        speciesProgress={speciesProgress}
        isSpeciesDetecting={isSpeciesDetecting}
        wildlifePhotosTotal={wildlifePhotosTotal}
        unscannedWildlifePhotos={unscannedWildlifePhotos}
        onRunSpeciesDetection={onRunSpeciesDetection}
        onPauseSpeciesDetection={onPauseSpeciesDetection}
        onResumeSpeciesDetection={onResumeSpeciesDetection}
        onStopSpeciesDetection={onStopSpeciesDetection}
        onOpenSpeciesInTimeline={onOpenSpeciesInTimeline}
      />

      {/* People Faces Section (Sharp In-Focus Face Avatars & Inline Naming) */}
      <PeopleFacesPanel
        people={people}
        allAssets={allAssets}
        selectedPersonId={null}
        onSelectPerson={(pid) => {
          if (!pid) return;
          const hit = people.find((p) => p.id === pid);
          if (hit) onOpenPersonInTimeline(hit);
        }}
        faceProgress={faceProgress}
        isFaceDetecting={isFaceDetecting}
        peoplePhotosTotal={peoplePhotosTotal}
        unscannedPeoplePhotos={unscannedPeoplePhotos}
        onRunFaceDetection={onRunFaceDetection}
        onPauseFaceDetection={onPauseFaceDetection}
        onResumeFaceDetection={onResumeFaceDetection}
        onStopFaceDetection={onStopFaceDetection}
        onRenamePerson={onRenamePerson}
        onMergePeople={onMergePeople}
        onToggleHidePerson={onToggleHidePerson}
        onExportPeopleXmp={onExportPeopleXmp}
      />

      {/* Image Focus Quality Overview (High / Medium / Low — Click to Filter Timeline) */}
      <QualityOverviewPanel
        subjectClassificationComplete={subjectClassificationComplete}
        qualityProgress={qualityProgress}
        isQualityDetecting={isQualityDetecting}
        qualityEligibleTotal={qualityEligibleTotal}
        unscannedQualityPhotos={unscannedQualityPhotos}
        qualityTierCounts={qualityTierCounts}
        onRunQualityDetection={onRunQualityDetection}
        onPauseQualityDetection={onPauseQualityDetection}
        onResumeQualityDetection={onResumeQualityDetection}
        onStopQualityDetection={onStopQualityDetection}
        onOpenQualityInTimeline={onOpenQualityInTimeline}
      />
    </div>
  );
};
