import React, { useMemo } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Focus,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Sparkles,
  Square,
} from "lucide-react";
import type { QualityDetectionProgress, QualityTier } from "../types";

interface QualityOverviewPanelProps {
  subjectClassificationComplete: boolean;
  qualityProgress: QualityDetectionProgress;
  isQualityDetecting: boolean;
  qualityEligibleTotal: number;
  unscannedQualityPhotos: number;
  qualityTierCounts: { hi: number; mid: number; low: number };
  onRunQualityDetection: (options?: { forceRescan?: boolean }) => void;
  onPauseQualityDetection: () => void;
  onResumeQualityDetection: () => void;
  onStopQualityDetection: () => void;
  onOpenQualityInTimeline: (tier: Exclude<QualityTier, "unrated">) => void;
}

const QUALITY_CARDS: Array<{
  tier: Exclude<QualityTier, "unrated">;
  label: string;
  subtitle: string;
  icon: React.FC<{ className?: string }>;
  accentText: string;
  accentBg: string;
  accentBorder: string;
  iconRing: string;
}> = [
  {
    tier: "hi",
    label: "High",
    subtitle: "Subject eye clearly in focus",
    icon: Eye,
    accentText: "text-emerald-400",
    accentBg: "bg-emerald-500/15",
    accentBorder: "hover:border-emerald-500/60",
    iconRing: "border-emerald-500/35",
  },
  {
    tier: "mid",
    label: "Medium",
    subtitle: "Subject mostly in focus",
    icon: Focus,
    accentText: "text-amber-400",
    accentBg: "bg-amber-500/15",
    accentBorder: "hover:border-amber-500/60",
    iconRing: "border-amber-500/35",
  },
  {
    tier: "low",
    label: "Low",
    subtitle: "Eye out of focus or blurry",
    icon: EyeOff,
    accentText: "text-rose-400",
    accentBg: "bg-rose-500/15",
    accentBorder: "hover:border-rose-500/60",
    iconRing: "border-rose-500/35",
  },
];

export const QualityOverviewPanel: React.FC<QualityOverviewPanelProps> = ({
  subjectClassificationComplete,
  qualityProgress,
  isQualityDetecting,
  qualityEligibleTotal,
  unscannedQualityPhotos,
  qualityTierCounts,
  onRunQualityDetection,
  onPauseQualityDetection,
  onResumeQualityDetection,
  onStopQualityDetection,
  onOpenQualityInTimeline,
}) => {
  const isPreparing =
    qualityProgress.phase === "downloading" || qualityProgress.phase === "loading";
  const isPaused = qualityProgress.phase === "paused";
  const isError = qualityProgress.phase === "error";
  const waitingForSubjects = !subjectClassificationComplete && !isQualityDetecting;

  const progressPct = useMemo(() => {
    if (isPreparing) {
      return Math.max(4, Math.min(15, Math.round(qualityProgress.downloadPercent * 0.15)));
    }
    if (qualityProgress.totalPhotos > 0) {
      const ratio = qualityProgress.scannedPhotos / qualityProgress.totalPhotos;
      return Math.min(100, Math.max(15, Math.round(15 + ratio * 85)));
    }
    if (qualityEligibleTotal > 0) {
      return Math.min(
        100,
        Math.round(((qualityEligibleTotal - unscannedQualityPhotos) / qualityEligibleTotal) * 100)
      );
    }
    return 0;
  }, [
    isPreparing,
    qualityProgress.downloadPercent,
    qualityProgress.scannedPhotos,
    qualityProgress.totalPhotos,
    qualityEligibleTotal,
    unscannedQualityPhotos,
  ]);

  const totalRated = qualityTierCounts.hi + qualityTierCounts.mid + qualityTierCounts.low;

  return (
    <div className="p-4 rounded-2xl bg-[var(--bg-panel)] border border-emerald-500/25 space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            <span>Image Focus Quality</span>
            {totalRated > 0 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
                {totalRated.toLocaleString()} rated
              </span>
            )}
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Evaluates subject and eye sharpness. Click any tier to filter those photos in your Timeline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {isQualityDetecting ? (
            <>
              {isPaused ? (
                <button
                  type="button"
                  onClick={onResumeQualityDetection}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1"
                >
                  <Play className="w-3.5 h-3.5" /> Resume
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onPauseQualityDetection}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium flex items-center gap-1"
                >
                  <Pause className="w-3.5 h-3.5 text-amber-400" /> Pause
                </button>
              )}
              <button
                type="button"
                onClick={onStopQualityDetection}
                className="px-2.5 py-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 border border-rose-500/40 text-rose-300 font-medium flex items-center gap-1"
              >
                <Square className="w-3 h-3 fill-current" /> Stop
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={qualityEligibleTotal === 0}
                onClick={() => onRunQualityDetection({ forceRescan: unscannedQualityPhotos === 0 })}
                title={
                  qualityEligibleTotal === 0
                    ? "Waiting for photos from subject detection"
                    : "Evaluate image eye and subject focus quality for classified photos"
                }
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 transition"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {unscannedQualityPhotos > 0
                  ? `Detect Quality (${unscannedQualityPhotos.toLocaleString()} ready)`
                  : "Detect Quality"}
              </button>
              {qualityEligibleTotal > 0 && unscannedQualityPhotos > 0 && totalRated > 0 && (
                <button
                  type="button"
                  onClick={() => onRunQualityDetection({ forceRescan: true })}
                  title="Re-evaluate focus quality across all classified photos"
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] font-medium flex items-center gap-1"
                >
                  <RotateCw className="w-3.5 h-3.5" /> Re-scan
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Non-Technical Status Bar */}
      {(isQualityDetecting ||
        isError ||
        waitingForSubjects ||
        (qualityEligibleTotal > 0 && unscannedQualityPhotos > 0)) && (
        <div
          className={`px-3 py-2.5 rounded-xl border text-xs space-y-1.5 ${
            isError
              ? "bg-rose-500/10 border-rose-500/40"
              : isQualityDetecting
              ? "bg-emerald-500/10 border-emerald-500/35"
              : "bg-[var(--bg-elevated)]/65 border-[var(--border-subtle)]"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium min-w-0">
              {isError ? (
                <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : isQualityDetecting && !isPaused ? (
                <RefreshCw className="w-3.5 h-3.5 text-emerald-400 animate-spin shrink-0" />
              ) : isPaused ? (
                <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : waitingForSubjects ? (
                <Clock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span className="truncate">
                {isError
                  ? qualityProgress.error || "Quality detection paused"
                  : isPaused
                  ? "Quality detection paused"
                  : isQualityDetecting
                  ? "Quality detection in progress"
                  : waitingForSubjects && qualityEligibleTotal > 0 && unscannedQualityPhotos > 0
                  ? `${unscannedQualityPhotos.toLocaleString()} classified photo${
                      unscannedQualityPhotos === 1 ? "" : "s"
                    } ready — click Detect Quality to start now`
                  : waitingForSubjects
                  ? "Runs automatically after subject detection finishes"
                  : `${(qualityEligibleTotal - unscannedQualityPhotos).toLocaleString()} of ${qualityEligibleTotal.toLocaleString()} photos evaluated`}
              </span>
            </span>

            {isQualityDetecting && !isError && (
              <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                {isPreparing
                  ? `${progressPct}%`
                  : `${qualityProgress.scannedPhotos.toLocaleString()} / ${qualityProgress.totalPhotos.toLocaleString()} photos`}
              </span>
            )}
          </div>

          {(isQualityDetecting ||
            (qualityEligibleTotal > 0 && unscannedQualityPhotos > 0)) && (
            <div className="h-1.5 w-full rounded-full bg-[var(--bg-panel)] overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  isPaused ? "bg-amber-500" : "bg-gradient-to-r from-emerald-500 to-teal-400"
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* 3 Clickable High / Medium / Low Quality Cards (No Photo Grid) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {QUALITY_CARDS.map((card) => {
          const Icon = card.icon;
          const count = qualityTierCounts[card.tier];
          return (
            <button
              key={card.tier}
              type="button"
              onClick={() => onOpenQualityInTimeline(card.tier)}
              className={`group text-left p-3.5 rounded-xl bg-[var(--bg-elevated)]/60 border border-[var(--border-subtle)] ${card.accentBorder} hover:bg-[var(--bg-elevated)] transition flex items-center gap-3 cursor-pointer`}
            >
              <div
                className={`w-11 h-11 rounded-xl ${card.accentBg} border ${card.iconRing} flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform`}
              >
                <Icon className={`w-5 h-5 ${card.accentText}`} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-bold">{card.label}</span>
                  <span className={`text-lg font-bold font-mono ${card.accentText}`}>
                    {count.toLocaleString()}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">{card.subtitle}</div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
