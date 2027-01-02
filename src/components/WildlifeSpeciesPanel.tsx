import React, { useMemo } from "react";
import {
  AlertCircle,
  Bird,
  CheckCircle2,
  Clock,
  MapPin,
  Pause,
  PawPrint,
  Play,
  RefreshCw,
  RotateCw,
  Sparkles,
  Square,
} from "lucide-react";
import type { Asset, SpeciesDetectionProgress, SpeciesLevel } from "../types";

interface SpeciesGroupItem {
  label: string;
  family: string | null;
  level: SpeciesLevel;
  category: "birds" | "animals";
  count: number;
  hasGeoAssisted: boolean;
}

interface WildlifeSpeciesPanelProps {
  allAssets: Asset[];
  subjectClassificationComplete: boolean;
  speciesProgress: SpeciesDetectionProgress;
  isSpeciesDetecting: boolean;
  wildlifePhotosTotal: number;
  unscannedWildlifePhotos: number;
  onRunSpeciesDetection: (options?: { forceRescan?: boolean }) => void;
  onPauseSpeciesDetection: () => void;
  onResumeSpeciesDetection: () => void;
  onStopSpeciesDetection: () => void;
  onOpenSpeciesInTimeline: (speciesLabel: string, category: "birds" | "animals") => void;
}

export const WildlifeSpeciesPanel: React.FC<WildlifeSpeciesPanelProps> = ({
  allAssets,
  subjectClassificationComplete,
  speciesProgress,
  isSpeciesDetecting,
  wildlifePhotosTotal,
  unscannedWildlifePhotos,
  onRunSpeciesDetection,
  onPauseSpeciesDetection,
  onResumeSpeciesDetection,
  onStopSpeciesDetection,
  onOpenSpeciesInTimeline,
}) => {
  const grouped = useMemo(() => {
    const birdMap = new Map<string, SpeciesGroupItem>();
    const animalMap = new Map<string, SpeciesGroupItem>();

    for (const a of allAssets) {
      if (a.isTrashed || a.mediaType === "video") continue;
      if (a.subjectCategory !== "birds" && a.subjectCategory !== "animals") continue;
      const label = a.speciesName?.trim();
      if (!label) continue;

      const map = a.subjectCategory === "birds" ? birdMap : animalMap;
      const key = label.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count++;
        if (a.speciesLevel === "species") existing.level = "species";
        if (a.speciesGeoRegion) existing.hasGeoAssisted = true;
      } else {
        map.set(key, {
          label,
          family: a.speciesFamily || null,
          level: a.speciesLevel === "species" ? "species" : "family",
          category: a.subjectCategory,
          count: 1,
          hasGeoAssisted: Boolean(a.speciesGeoRegion),
        });
      }
    }

    const sortGroups = (m: Map<string, SpeciesGroupItem>) =>
      Array.from(m.values()).sort((a, b) =>
        b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label)
      );

    return {
      birds: sortGroups(birdMap),
      animals: sortGroups(animalMap),
      totalDistinct: birdMap.size + animalMap.size,
    };
  }, [allAssets]);

  const isPreparing =
    speciesProgress.phase === "downloading" || speciesProgress.phase === "loading";
  const isPaused = speciesProgress.phase === "paused";
  const isError = speciesProgress.phase === "error";
  const waitingForSubjects = !subjectClassificationComplete && !isSpeciesDetecting;

  const progressPct = useMemo(() => {
    if (isPreparing) {
      return Math.max(4, Math.min(15, Math.round(speciesProgress.downloadPercent * 0.15)));
    }
    if (speciesProgress.totalBursts > 0) {
      const ratio = speciesProgress.processedBursts / speciesProgress.totalBursts;
      return Math.min(100, Math.max(15, Math.round(15 + ratio * 85)));
    }
    if (wildlifePhotosTotal > 0) {
      return Math.min(
        100,
        Math.round(((wildlifePhotosTotal - unscannedWildlifePhotos) / wildlifePhotosTotal) * 100)
      );
    }
    return 0;
  }, [
    isPreparing,
    speciesProgress.downloadPercent,
    speciesProgress.processedBursts,
    speciesProgress.totalBursts,
    wildlifePhotosTotal,
    unscannedWildlifePhotos,
  ]);

  const renderGroupSection = (
    title: string,
    items: SpeciesGroupItem[],
    category: "birds" | "animals"
  ) => {
    if (items.length === 0) return null;
    const isBird = category === "birds";
    const Icon = isBird ? Bird : PawPrint;
    const iconColor = isBird ? "text-sky-400" : "text-amber-400";
    const pillClasses = isBird
      ? "bg-sky-500/10 hover:bg-sky-500/20 border-sky-500/30 hover:border-sky-400/60"
      : "bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/30 hover:border-amber-400/60";
    const countClasses = isBird ? "text-sky-300" : "text-amber-300";

    return (
      <div className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
          <Icon className={`w-3.5 h-3.5 ${iconColor}`} />
          <span>{title}</span>
          <span className="text-[10px] font-normal text-[var(--text-muted)]">
            ({items.length})
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {items.map((item) => (
            <button
              key={`${category}-${item.label}`}
              type="button"
              onClick={() => onOpenSpeciesInTimeline(item.label, category)}
              title={
                item.level === "species"
                  ? `View ${item.count.toLocaleString()} ${item.label} photo${item.count === 1 ? "" : "s"} in Timeline`
                  : `Family fallback (${item.label}) — click to view ${item.count.toLocaleString()} photo${item.count === 1 ? "" : "s"} in Timeline`
              }
              className={`px-3 py-1.5 rounded-xl border text-xs flex items-center gap-2 transition cursor-pointer ${pillClasses}`}
            >
              <span className="font-semibold text-[var(--text-primary)]">{item.label}</span>
              {item.level === "family" && (
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-black/20 text-[var(--text-muted)]">
                  Family
                </span>
              )}
              {item.hasGeoAssisted && (
                <span title="Location helped identify this wildlife">
                  <MapPin className="w-3 h-3 text-emerald-400/80 shrink-0" />
                </span>
              )}
              <span className={`font-mono text-[11px] font-bold ${countClasses}`}>
                {item.count.toLocaleString()}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="p-4 rounded-2xl bg-[var(--bg-panel)] border border-sky-500/25 space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Bird className="w-4 h-4 text-sky-400" />
            <span>Birds &amp; Animals Species</span>
            {grouped.totalDistinct > 0 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300">
                {grouped.totalDistinct} {grouped.totalDistinct === 1 ? "group" : "groups"}
              </span>
            )}
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Uses photo location when available, tagging exact species only at very high confidence and falling back to family otherwise. Click any tag to view in Timeline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {isSpeciesDetecting ? (
            <>
              {isPaused ? (
                <button
                  type="button"
                  onClick={onResumeSpeciesDetection}
                  className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold flex items-center gap-1"
                >
                  <Play className="w-3.5 h-3.5" /> Resume
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onPauseSpeciesDetection}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium flex items-center gap-1"
                >
                  <Pause className="w-3.5 h-3.5 text-amber-400" /> Pause
                </button>
              )}
              <button
                type="button"
                onClick={onStopSpeciesDetection}
                className="px-2.5 py-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 border border-rose-500/40 text-rose-300 font-medium flex items-center gap-1"
              >
                <Square className="w-3 h-3 fill-current" /> Stop
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={wildlifePhotosTotal === 0}
                onClick={() => onRunSpeciesDetection({ forceRescan: unscannedWildlifePhotos === 0 })}
                title={
                  wildlifePhotosTotal === 0
                    ? "Waiting for Birds or Animals photos from subject detection"
                    : "Identify species for Birds and Animals photos whose subject detection is complete"
                }
                className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 transition"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {unscannedWildlifePhotos > 0
                  ? `Identify Species (${unscannedWildlifePhotos.toLocaleString()} ready)`
                  : "Identify Species"}
              </button>
              {wildlifePhotosTotal > 0 && unscannedWildlifePhotos > 0 && grouped.totalDistinct > 0 && (
                <button
                  type="button"
                  onClick={() => onRunSpeciesDetection({ forceRescan: true })}
                  title="Re-identify species across all classified Birds and Animals photos"
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] font-medium flex items-center gap-1"
                >
                  <RotateCw className="w-3.5 h-3.5" /> Re-scan
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Simple Non-Technical Status Strip */}
      {(isSpeciesDetecting ||
        isError ||
        waitingForSubjects ||
        (wildlifePhotosTotal > 0 && unscannedWildlifePhotos > 0)) && (
        <div
          className={`px-3 py-2.5 rounded-xl border text-xs space-y-1.5 ${
            isError
              ? "bg-rose-500/10 border-rose-500/40"
              : isSpeciesDetecting
              ? "bg-sky-500/10 border-sky-500/35"
              : "bg-[var(--bg-elevated)]/65 border-[var(--border-subtle)]"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium min-w-0">
              {isError ? (
                <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : isSpeciesDetecting && !isPaused ? (
                <RefreshCw className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
              ) : isPaused ? (
                <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : waitingForSubjects ? (
                <Clock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span className="truncate">
                {isError
                  ? speciesProgress.error || "Species detection paused"
                  : isPaused
                  ? "Species detection paused"
                  : isSpeciesDetecting
                  ? "Species detection in progress"
                  : waitingForSubjects && wildlifePhotosTotal > 0 && unscannedWildlifePhotos > 0
                  ? `${unscannedWildlifePhotos.toLocaleString()} classified bird & animal photo${
                      unscannedWildlifePhotos === 1 ? "" : "s"
                    } ready — click Identify Species to start now`
                  : waitingForSubjects
                  ? "Runs automatically after subject detection finishes"
                  : `${(wildlifePhotosTotal - unscannedWildlifePhotos).toLocaleString()} of ${wildlifePhotosTotal.toLocaleString()} bird & animal photos analyzed`}
              </span>
            </span>

            {isSpeciesDetecting && !isError && (
              <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                {isPreparing
                  ? `${progressPct}%`
                  : `${speciesProgress.scannedWildlifePhotos.toLocaleString()} / ${speciesProgress.totalWildlifePhotos.toLocaleString()} photos`}
              </span>
            )}
          </div>

          {(isSpeciesDetecting ||
            (wildlifePhotosTotal > 0 && unscannedWildlifePhotos > 0)) && (
            <div className="h-1.5 w-full rounded-full bg-[var(--bg-panel)] overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  isPaused ? "bg-amber-500" : "bg-gradient-to-r from-sky-500 to-emerald-400"
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* Detected Species & Families Tags (No Photo Grid — Click to Jump to Filtered Timeline) */}
      {grouped.totalDistinct === 0 ? (
        <div className="p-5 rounded-xl border border-dashed border-[var(--border-subtle)] text-center text-xs text-[var(--text-secondary)]">
          {isSpeciesDetecting
            ? "Species detection in progress..."
            : wildlifePhotosTotal > 0
            ? 'Click "Identify Species" above to tag the Birds and Animals photos already classified.'
            : waitingForSubjects
            ? "Species detection will begin automatically once subject detection finishes."
            : "No Birds or Animals photos detected yet."}
        </div>
      ) : (
        <div className="space-y-4">
          {renderGroupSection("Birds", grouped.birds, "birds")}
          {renderGroupSection("Animals", grouped.animals, "animals")}
        </div>
      )}
    </div>
  );
};
