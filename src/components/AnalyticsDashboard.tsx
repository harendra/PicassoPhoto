import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  CalendarDays,
  Camera,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  TrendingUp,
} from "lucide-react";
import { Asset, LibraryFolder, SystemStorageInfo } from "../types";
import { desktopApi, formatBytes, formatExifText, isTauriRuntime } from "../lib/api";

interface DayActivity {
  dayKey: string;
  count: number;
  photoCount: number;
  videoCount: number;
  bytes: number;
}

interface YearlyMetric {
  year: string;
  photoCount: number;
  rawCount: number;
  stdPhotoCount: number;
  videoCount: number;
  totalBytes: number;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

const DEFAULT_STD_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB typical JPEG
const DEFAULT_RAW_PHOTO_BYTES = 40 * 1024 * 1024; // 40 MB typical RAW

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function makeDayKey(year: number, month0: number, day: number): string {
  return `${year}-${pad2(month0 + 1)}-${pad2(day)}`;
}

function formatReadableDay(dayKey: string): string {
  const d = new Date(`${dayKey}T12:00:00Z`);
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return Math.round(n).toLocaleString();
}

function formatApproxCapacity(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 10_000_000) return `~${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000_000) return `~${(n / 1_000_000).toFixed(2)}M`;
  return `~${Math.floor(n).toLocaleString()}`;
}

function niceCountCeiling(maxVal: number): number {
  if (maxVal <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(maxVal)));
  const frac = maxVal / exp;
  const nice = frac <= 1 ? 1 : frac <= 1.5 ? 1.5 : frac <= 2 ? 2 : frac <= 3 ? 3 : frac <= 5 ? 5 : frac <= 7.5 ? 7.5 : 10;
  return Math.max(3, Math.ceil(nice * exp));
}

function niceByteCeiling(maxBytes: number): number {
  if (maxBytes <= 0) return 1024 * 1024 * 100; // 100 MB
  const unitIdx = Math.min(4, Math.floor(Math.log(maxBytes) / Math.log(1024)));
  const unitBase = Math.pow(1024, unitIdx);
  const scaled = maxBytes / unitBase;
  const exp = Math.pow(10, Math.floor(Math.log10(Math.max(1, scaled))));
  const frac = scaled / exp;
  const nice = frac <= 1 ? 1 : frac <= 1.5 ? 1.5 : frac <= 2 ? 2 : frac <= 3 ? 3 : frac <= 5 ? 5 : frac <= 7.5 ? 7.5 : 10;
  return Math.ceil(nice * exp * unitBase);
}

/**
 * Fritsch-Carlson monotone cubic Bezier spline path:
 * Produces silky-smooth curves that NEVER overshoot peaks or dip below zero.
 */
function buildMonotoneSplinePath(points: Array<{ x: number; y: number }>): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (n === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }

  const dx: number[] = [];
  const dy: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dxi = Math.max(0.001, points[i + 1].x - points[i].x);
    const dyi = points[i + 1].y - points[i].y;
    dx.push(dxi);
    dy.push(dyi);
    slopes.push(dyi / dxi);
  }

  const tangents: number[] = new Array(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
    }
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const seg = dx[i] / 3;
    const cp1x = p0.x + seg;
    const cp1y = p0.y + tangents[i] * seg;
    const cp2x = p1.x - seg;
    const cp2y = p1.y - tangents[i + 1] * seg;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function buildAreaPath(points: Array<{ x: number; y: number }>, baselineY: number): string {
  if (points.length < 2) return "";
  const line = buildMonotoneSplinePath(points);
  const first = points[0];
  const last = points[points.length - 1];
  return `${line} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
}

function getGreenDayStyle(count: number, maxDayCount: number): string {
  if (count <= 0) return "";
  const ratio = maxDayCount > 4 ? count / maxDayCount : count / 4;
  if (count >= 50 || ratio >= 0.78) {
    return "bg-emerald-700 hover:bg-emerald-600 text-white font-bold ring-1 ring-emerald-300/70 shadow-sm shadow-emerald-600/35";
  }
  if (count >= 20 || ratio >= 0.45) {
    return "bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-sm shadow-emerald-600/25";
  }
  if (count >= 5 || ratio >= 0.18) {
    return "bg-emerald-500 hover:bg-emerald-400 text-white font-semibold";
  }
  return "bg-emerald-400 hover:bg-emerald-300 text-emerald-950 font-semibold";
}

function buildPreviewSystemStorage(): SystemStorageInfo {
  const cTotal = 512 * 1024 * 1024 * 1024;
  const cAvail = 168 * 1024 * 1024 * 1024;
  const dTotal = 2000 * 1024 * 1024 * 1024;
  const dAvail = 842 * 1024 * 1024 * 1024;
  return {
    totalBytes: cTotal + dTotal,
    availableBytes: cAvail + dAvail,
    usedBytes: cTotal - cAvail + (dTotal - dAvail),
    libraryDrivesTotalBytes: dTotal,
    libraryDrivesAvailableBytes: dAvail,
    drives: [
      {
        id: "D:\\",
        label: "Photos SSD (D:)",
        mountPath: "D:\\",
        totalBytes: dTotal,
        availableBytes: dAvail,
        usedBytes: dTotal - dAvail,
        isLibraryDrive: true,
        isRemovable: false,
        libraryFolderNames: ["HokkaidoTrip", "Yosemite Autumn"],
      },
      {
        id: "C:\\",
        label: "Local Disk (C:)",
        mountPath: "C:\\",
        totalBytes: cTotal,
        availableBytes: cAvail,
        usedBytes: cTotal - cAvail,
        isLibraryDrive: false,
        isRemovable: false,
        libraryFolderNames: [],
      },
    ],
  };
}

/* ================= ANIMATED YEARLY LINE GRAPH ================= */
const YearlyAnimatedLineGraph: React.FC<{
  data: YearlyMetric[];
  totalLibraryBytes: number;
  onSelectYear?: (year: string) => void;
}> = ({ data, totalLibraryBytes, onSelectYear }) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = useState(760);
  const [showPhotos, setShowPhotos] = useState(true);
  const [showStorage, setShowStorage] = useState(true);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [animKey, setAnimKey] = useState(1);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(320, Math.floor(el.clientWidth));
      setChartWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const height = 276;
  const padLeft = 56;
  const padRight = 72;
  const padTop = 22;
  const padBottom = 36;
  const innerW = Math.max(120, chartWidth - padLeft - padRight);
  const innerH = height - padTop - padBottom;
  const baselineY = padTop + innerH;

  const { maxPhotos, maxBytes, photoPts, storagePts, peakPhotoYear, peakStorageYear } = useMemo(() => {
    const rawMaxP = data.reduce((m, d) => Math.max(m, d.photoCount), 0);
    const rawMaxB = data.reduce((m, d) => Math.max(m, d.totalBytes), 0);
    const mP = niceCountCeiling(rawMaxP);
    const mB = niceByteCeiling(rawMaxB);

    const n = data.length;
    const xFor = (i: number) => (n <= 1 ? padLeft + innerW / 2 : padLeft + (i / (n - 1)) * innerW);
    const pPts = data.map((d, i) => ({
      x: xFor(i),
      y: baselineY - (d.photoCount / mP) * innerH,
    }));
    const sPts = data.map((d, i) => ({
      x: xFor(i),
      y: baselineY - (d.totalBytes / mB) * innerH,
    }));

    let bestP: YearlyMetric | null = null;
    let bestS: YearlyMetric | null = null;
    for (const row of data) {
      if (!bestP || row.photoCount > bestP.photoCount) bestP = row;
      if (!bestS || row.totalBytes > bestS.totalBytes) bestS = row;
    }

    return {
      maxPhotos: mP,
      maxBytes: mB,
      photoPts: pPts,
      storagePts: sPts,
      peakPhotoYear: bestP && bestP.photoCount > 0 ? bestP : null,
      peakStorageYear: bestS && bestS.totalBytes > 0 ? bestS : null,
    };
  }, [data, innerW, innerH, padLeft, baselineY]);

  const photoLinePath = useMemo(() => buildMonotoneSplinePath(photoPts), [photoPts]);
  const photoAreaPath = useMemo(() => buildAreaPath(photoPts, baselineY), [photoPts, baselineY]);
  const storageLinePath = useMemo(() => buildMonotoneSplinePath(storagePts), [storagePts]);
  const storageAreaPath = useMemo(() => buildAreaPath(storagePts, baselineY), [storagePts, baselineY]);

  const tickRatios = [0, 1 / 3, 2 / 3, 1];
  const xLabelStep = data.length > 14 ? Math.ceil(data.length / 10) : 1;
  const staggerMs = data.length > 1 ? Math.min(85, Math.floor(680 / data.length)) : 0;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (data.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    if (mx < padLeft - 24 || mx > chartWidth - padRight + 24) {
      setHoveredIdx(null);
      return;
    }
    if (data.length === 1) {
      setHoveredIdx(0);
      return;
    }
    const rel = Math.max(0, Math.min(1, (mx - padLeft) / innerW));
    const idx = Math.round(rel * (data.length - 1));
    setHoveredIdx(Math.max(0, Math.min(data.length - 1, idx)));
  };

  const hovered = hoveredIdx != null ? data[hoveredIdx] : null;
  const hoveredX = hoveredIdx != null ? (photoPts[hoveredIdx]?.x ?? padLeft) : 0;
  const tooltipOnLeft = hoveredX > chartWidth * 0.58;

  return (
    <div className="p-5 rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-blue-400" />
            Yearly Photos Taken &amp; Storage Used
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Annual photo volume (left axis) and storage footprint (right axis)
            {peakPhotoYear && (
              <>
                {" · "}Peak year: <span className="font-semibold text-[var(--text-primary)]">{peakPhotoYear.year}</span> (
                {peakPhotoYear.photoCount.toLocaleString()} photos)
              </>
            )}
            {peakStorageYear && peakStorageYear.year !== peakPhotoYear?.year && (
              <>
                {" · "}Peak storage: <span className="font-semibold text-[var(--text-primary)]">{peakStorageYear.year}</span> (
                {formatBytes(peakStorageYear.totalBytes)})
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => {
              if (showPhotos && !showStorage) return;
              setShowPhotos((v) => !v);
              setAnimKey((k) => k + 1);
            }}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1.5 transition ${
              showPhotos
                ? "bg-blue-500/15 border-blue-500/50 text-blue-400 font-semibold"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-muted)]"
            }`}
          >
            <span className="w-2.5 h-2.5 rounded-full bg-blue-500" />
            Photos Taken
          </button>

          <button
            type="button"
            onClick={() => {
              if (showStorage && !showPhotos) return;
              setShowStorage((v) => !v);
              setAnimKey((k) => k + 1);
            }}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1.5 transition ${
              showStorage
                ? "bg-amber-500/15 border-amber-500/50 text-amber-400 font-semibold"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-muted)]"
            }`}
          >
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
            Storage Used
          </button>

          <button
            type="button"
            onClick={() => setAnimKey((k) => k + 1)}
            title="Replay chart animation"
            className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {data.length === 0 ? (
        <div className="h-52 rounded-xl border border-dashed border-[var(--border-subtle)] flex items-center justify-center text-xs text-[var(--text-secondary)]">
          Add photo folders to see your yearly photos and storage trends.
        </div>
      ) : (
        <div ref={wrapRef} className="relative w-full select-none">
          <svg
            key={animKey}
            width={chartWidth}
            height={height}
            viewBox={`0 0 ${chartWidth} ${height}`}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoveredIdx(null)}
            onClick={() => {
              if (hovered && onSelectYear) {
                onSelectYear(hovered.year);
              }
            }}
            className={`w-full overflow-visible ${hovered && onSelectYear ? "cursor-pointer" : ""}`}
          >
            <defs>
              <linearGradient id="analyticsPhotosGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.30" />
                <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.01" />
              </linearGradient>
              <linearGradient id="analyticsStorageGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.26" />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines & dual Y-axis tick labels */}
            {tickRatios.map((r, i) => {
              const y = baselineY - r * innerH;
              const photoTick = Math.round(maxPhotos * r);
              const byteTick = Math.round(maxBytes * r);
              return (
                <g key={i}>
                  <line
                    x1={padLeft}
                    x2={chartWidth - padRight}
                    y1={y}
                    y2={y}
                    stroke="var(--border-subtle)"
                    strokeWidth={i === 0 ? 1.2 : 1}
                    strokeDasharray={i === 0 ? undefined : "4 4"}
                    opacity={i === 0 ? 0.9 : 0.65}
                  />
                  {showPhotos && (
                    <text
                      x={padLeft - 10}
                      y={y + 3.5}
                      textAnchor="end"
                      fontSize="10"
                      fill="#60a5fa"
                      fontWeight="500"
                    >
                      {formatCompactCount(photoTick)}
                    </text>
                  )}
                  {showStorage && (
                    <text
                      x={chartWidth - padRight + 10}
                      y={y + 3.5}
                      textAnchor="start"
                      fontSize="10"
                      fill="#fbbf24"
                      fontWeight="500"
                    >
                      {r === 0 ? "0 B" : formatBytes(byteTick)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Axis Titles */}
            {showPhotos && (
              <text x={padLeft} y={12} textAnchor="start" fontSize="10" fill="#60a5fa" fontWeight="600">
                Photos
              </text>
            )}
            {showStorage && (
              <text
                x={chartWidth - padRight}
                y={12}
                textAnchor="end"
                fontSize="10"
                fill="#fbbf24"
                fontWeight="600"
              >
                Storage
              </text>
            )}

            {/* Area fills */}
            {showStorage && storageAreaPath && (
              <path d={storageAreaPath} fill="url(#analyticsStorageGrad)" className="analytics-area-fill" />
            )}
            {showPhotos && photoAreaPath && (
              <path d={photoAreaPath} fill="url(#analyticsPhotosGrad)" className="analytics-area-fill" />
            )}

            {/* Animated Line Paths */}
            {showStorage && storagePts.length >= 2 && (
              <path
                d={storageLinePath}
                pathLength={1000}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="analytics-line-path-delayed"
              />
            )}
            {showPhotos && photoPts.length >= 2 && (
              <path
                d={photoLinePath}
                pathLength={1000}
                fill="none"
                stroke="#3b82f6"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="analytics-line-path"
              />
            )}

            {/* Hover vertical crosshair */}
            {hoveredIdx != null && (
              <line
                x1={hoveredX}
                x2={hoveredX}
                y1={padTop}
                y2={baselineY}
                stroke="var(--text-muted)"
                strokeWidth="1"
                strokeDasharray="3 3"
                opacity="0.7"
              />
            )}

            {/* Data point markers (Storage) */}
            {showStorage &&
              storagePts.map((pt, i) => {
                const isHov = hoveredIdx === i;
                const isLatest = i === storagePts.length - 1;
                return (
                  <g key={`s-${data[i].year}`}>
                    {isLatest && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={5}
                        fill="none"
                        stroke="#f59e0b"
                        strokeWidth="1.5"
                        className="analytics-pulse-halo"
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isHov ? 6 : data.length === 1 ? 6 : 4}
                      fill="#f59e0b"
                      stroke="var(--bg-panel)"
                      strokeWidth="2"
                      className="analytics-dot"
                      style={{ animationDelay: `${220 + i * staggerMs}ms` }}
                    />
                  </g>
                );
              })}

            {/* Data point markers (Photos) */}
            {showPhotos &&
              photoPts.map((pt, i) => {
                const isHov = hoveredIdx === i;
                const isLatest = i === photoPts.length - 1;
                return (
                  <g key={`p-${data[i].year}`}>
                    {isLatest && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={5}
                        fill="none"
                        stroke="#3b82f6"
                        strokeWidth="1.5"
                        className="analytics-pulse-halo"
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isHov ? 6.5 : data.length === 1 ? 6.5 : 4.2}
                      fill="#3b82f6"
                      stroke="var(--bg-panel)"
                      strokeWidth="2"
                      className="analytics-dot"
                      style={{ animationDelay: `${120 + i * staggerMs}ms` }}
                    />
                  </g>
                );
              })}

            {/* X-axis Year labels */}
            {data.map((d, i) => {
              const showLabel = i % xLabelStep === 0 || i === data.length - 1 || hoveredIdx === i;
              if (!showLabel) return null;
              const isHov = hoveredIdx === i;
              return (
                <text
                  key={`x-${d.year}`}
                  x={photoPts[i].x}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight={isHov ? "700" : "500"}
                  fill={isHov ? "var(--text-primary)" : "var(--text-secondary)"}
                >
                  {d.year}
                </text>
              );
            })}
          </svg>

          {/* Interactive Floating Tooltip */}
          {hovered && hoveredIdx != null && (
            <div
              style={{
                left: tooltipOnLeft
                  ? `${Math.max(8, hoveredX - 228)}px`
                  : `${Math.min(chartWidth - 224, hoveredX + 14)}px`,
                top: "14px",
              }}
              className="pointer-events-none absolute z-20 w-54 rounded-xl bg-[var(--bg-elevated)]/96 backdrop-blur-md border border-[var(--border-subtle)] shadow-2xl p-3 text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1">
                <span className="font-bold text-sm">{hovered.year}</span>
                <span className="text-[10px] text-[var(--text-muted)]">
                  {totalLibraryBytes > 0
                    ? `${Math.round((hovered.totalBytes / totalLibraryBytes) * 100)}% of library`
                    : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span className="w-2 h-2 rounded-full bg-blue-500" /> Photos Taken
                </span>
                <span className="font-semibold font-mono">{hovered.photoCount.toLocaleString()}</span>
              </div>
              {(hovered.rawCount > 0 || hovered.stdPhotoCount > 0 || hovered.videoCount > 0) && (
                <div className="text-[10px] text-[var(--text-muted)] pl-3.5">
                  {hovered.rawCount > 0 ? `${hovered.rawCount.toLocaleString()} RAW` : ""}
                  {hovered.rawCount > 0 && hovered.stdPhotoCount > 0 ? " · " : ""}
                  {hovered.stdPhotoCount > 0 ? `${hovered.stdPhotoCount.toLocaleString()} Standard` : ""}
                  {hovered.videoCount > 0
                    ? `${hovered.rawCount > 0 || hovered.stdPhotoCount > 0 ? " · " : ""}${hovered.videoCount.toLocaleString()} Video${
                        hovered.videoCount === 1 ? "" : "s"
                      }`
                    : ""}
                </div>
              )}
              <div className="flex items-center justify-between pt-0.5">
                <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span className="w-2 h-2 rounded-full bg-amber-500" /> Storage Used
                </span>
                <span className="font-semibold font-mono">{formatBytes(hovered.totalBytes)}</span>
              </div>
              {onSelectYear && (
                <div className="text-[10px] text-emerald-400 pt-1 border-t border-[var(--border-subtle)]">
                  Click to view {hovered.year} in calendar
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ================= MAIN ANALYTICS DASHBOARD ================= */
export const AnalyticsDashboard: React.FC<{
  assets: Asset[];
  folders?: LibraryFolder[];
  onJumpToDate?: (dayKey: string) => void;
}> = ({ assets, folders = [], onJumpToDate }) => {
  const calendarSectionRef = useRef<HTMLDivElement | null>(null);

  // Current local date ("to date" boundary for the Full-Year Calendar)
  const todayInfo = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month0 = now.getMonth();
    const day = now.getDate();
    return {
      year,
      month0,
      day,
      key: makeDayKey(year, month0, day),
    };
  }, []);

  // Single O(N) pass over all active assets for KPIs, Calendar, Yearly Graph, and Camera/Lens charts
  const stats = useMemo(() => {
    let activeCount = 0;
    let totalBytes = 0;
    let rawCount = 0;
    let rawBytes = 0;
    let stdPhotoCount = 0;
    let stdPhotoBytes = 0;
    let videoCount = 0;
    let videoBytes = 0;

    const dayMap = new Map<string, DayActivity>();
    const yearMap = new Map<string, YearlyMetric>();
    const camMap = new Map<string, number>();
    const lensMap = new Map<string, number>();

    for (const a of assets) {
      if (a.isTrashed) continue;
      activeCount++;
      const sz = Math.max(0, a.fileSizeBytes || 0);
      totalBytes += sz;

      const isVideo = a.mediaType === "video";
      const isRaw = a.mediaType === "raw";
      if (isVideo) {
        videoCount++;
        videoBytes += sz;
      } else if (isRaw) {
        rawCount++;
        rawBytes += sz;
      } else {
        stdPhotoCount++;
        stdPhotoBytes += sz;
      }

      if (a.effectiveDate && a.effectiveDate.length >= 10) {
        const dayKey = a.effectiveDate.slice(0, 10);
        const yearStr = dayKey.slice(0, 4);
        if (/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
          let dayEntry = dayMap.get(dayKey);
          if (!dayEntry) {
            dayEntry = { dayKey, count: 0, photoCount: 0, videoCount: 0, bytes: 0 };
            dayMap.set(dayKey, dayEntry);
          }
          dayEntry.count++;
          if (isVideo) dayEntry.videoCount++;
          else dayEntry.photoCount++;
          dayEntry.bytes += sz;
        }

        if (/^\d{4}$/.test(yearStr)) {
          let yEntry = yearMap.get(yearStr);
          if (!yEntry) {
            yEntry = {
              year: yearStr,
              photoCount: 0,
              rawCount: 0,
              stdPhotoCount: 0,
              videoCount: 0,
              totalBytes: 0,
            };
            yearMap.set(yearStr, yEntry);
          }
          if (isVideo) {
            yEntry.videoCount++;
          } else {
            yEntry.photoCount++;
            if (isRaw) yEntry.rawCount++;
            else yEntry.stdPhotoCount++;
          }
          yEntry.totalBytes += sz;
        }
      }

      const camKey = formatExifText(a.exif?.cameraModel) || "Unknown / Video";
      camMap.set(camKey, (camMap.get(camKey) || 0) + 1);
      const lensKey = formatExifText(a.exif?.lensModel) || "Unknown / N/A";
      lensMap.set(lensKey, (lensMap.get(lensKey) || 0) + 1);
    }

    // Build chronological yearly series (filling intermediate empty years when span <= 20 years)
    const presentYears = Array.from(yearMap.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const yearlySeries: YearlyMetric[] = [];
    if (presentYears.length > 0) {
      const minY = parseInt(presentYears[0], 10);
      const maxY = parseInt(presentYears[presentYears.length - 1], 10);
      if (maxY - minY <= 20) {
        for (let y = minY; y <= maxY; y++) {
          const ys = String(y);
          yearlySeries.push(
            yearMap.get(ys) || {
              year: ys,
              photoCount: 0,
              rawCount: 0,
              stdPhotoCount: 0,
              videoCount: 0,
              totalBytes: 0,
            }
          );
        }
      } else {
        for (const ys of presentYears) {
          const m = yearMap.get(ys);
          if (m) yearlySeries.push(m);
        }
      }
    }

    const availableYearsDesc = Array.from(
      new Set([String(todayInfo.year), ...presentYears])
    ).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

    const totalPhotoCount = rawCount + stdPhotoCount;
    const totalPhotoBytes = rawBytes + stdPhotoBytes;

    return {
      activeCount,
      totalBytes,
      rawCount,
      rawBytes,
      stdPhotoCount,
      stdPhotoBytes,
      videoCount,
      videoBytes,
      totalPhotoCount,
      totalPhotoBytes,
      dayMap,
      yearlySeries,
      availableYearsDesc,
      latestActiveYear: presentYears.length > 0 ? presentYears[presentYears.length - 1] : null,
      byCamera: Array.from(camMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10),
      byLens: Array.from(lensMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10),
    };
  }, [assets, todayInfo.year]);

  // System storage state (live OS drives in Tauri mode, preview estimate in browser mode)
  const [systemStorage, setSystemStorage] = useState<SystemStorageInfo | null>(null);
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageIsPreview, setStorageIsPreview] = useState(false);
  const [selectedDriveScope, setSelectedDriveScope] = useState<string>("all");

  const loadSystemStorage = useCallback(async () => {
    setStorageLoading(true);
    try {
      if (isTauriRuntime()) {
        const info = await desktopApi.getSystemStorage();
        setSystemStorage(info);
        setStorageIsPreview(false);
      } else {
        setSystemStorage(buildPreviewSystemStorage());
        setStorageIsPreview(true);
      }
    } catch {
      setSystemStorage(null);
    } finally {
      setStorageLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSystemStorage();
  }, [loadSystemStorage, folders.length]);

  // Active storage numbers based on selected drive scope (default: "all" = Total Remaining System Storage)
  const storageView = useMemo(() => {
    if (!systemStorage) return null;
    const hasLibSubset =
      systemStorage.drives.some((d) => d.isLibraryDrive) &&
      systemStorage.drives.some((d) => !d.isLibraryDrive);

    let totalBytes = systemStorage.totalBytes;
    let availableBytes = systemStorage.availableBytes;
    let scopeLabel = "All System Drives";

    if (selectedDriveScope === "library" && hasLibSubset) {
      totalBytes = systemStorage.libraryDrivesTotalBytes;
      availableBytes = systemStorage.libraryDrivesAvailableBytes;
      scopeLabel = "Photo Library Drives";
    } else if (selectedDriveScope !== "all" && selectedDriveScope !== "library") {
      const hit = systemStorage.drives.find((d) => d.id === selectedDriveScope);
      if (hit) {
        totalBytes = hit.totalBytes;
        availableBytes = hit.availableBytes;
        scopeLabel = hit.label;
      }
    }

    const usedBytes = Math.max(0, totalBytes - availableBytes);
    const freePct = totalBytes > 0 ? Math.round((availableBytes / totalBytes) * 100) : 0;
    const usedPct = totalBytes > 0 ? Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)) : 0;
    const librarySharePct =
      totalBytes > 0 ? Math.min(usedPct, (stats.totalBytes / totalBytes) * 100) : 0;

    // Average photo size estimates from the user's real library (with sensible defaults when empty)
    const hasPhotos = stats.totalPhotoCount > 0 && stats.totalPhotoBytes > 0;
    const hasStd = stats.stdPhotoCount > 0 && stats.stdPhotoBytes > 0;
    const hasRaw = stats.rawCount > 0 && stats.rawBytes > 0;

    const avgPhotoBytes = Math.max(
      100_000,
      hasPhotos ? stats.totalPhotoBytes / stats.totalPhotoCount : DEFAULT_STD_PHOTO_BYTES
    );
    const avgStdBytes = Math.max(
      100_000,
      hasStd ? stats.stdPhotoBytes / stats.stdPhotoCount : DEFAULT_STD_PHOTO_BYTES
    );
    const avgRawBytes = Math.max(
      100_000,
      hasRaw ? stats.rawBytes / stats.rawCount : DEFAULT_RAW_PHOTO_BYTES
    );

    return {
      totalBytes,
      availableBytes,
      usedBytes,
      freePct,
      usedPct,
      librarySharePct,
      scopeLabel,
      hasLibSubset,
      hasPhotos,
      hasStd,
      hasRaw,
      avgPhotoBytes,
      avgStdBytes,
      avgRawBytes,
      approxPhotos: Math.floor(availableBytes / avgPhotoBytes),
      approxStdPhotos: Math.floor(availableBytes / avgStdBytes),
      approxRawPhotos: Math.floor(availableBytes / avgRawBytes),
    };
  }, [systemStorage, selectedDriveScope, stats]);

  // Full-Year Calendar (To Date) state: defaults to "rolling" (full 12 months ending today)
  const [calendarMode, setCalendarMode] = useState<string>("rolling");
  const [hoveredDay, setHoveredDay] = useState<DayActivity | null>(null);

  // Build the 12 months to render in the Full-Year Calendar
  const calendarMonths = useMemo(() => {
    const list: Array<{ year: number; month0: number }> = [];
    if (calendarMode === "rolling") {
      // 12 consecutive months ending with the current month (full year to date)
      for (let offset = 11; offset >= 0; offset--) {
        const d = new Date(todayInfo.year, todayInfo.month0 - offset, 1);
        list.push({ year: d.getFullYear(), month0: d.getMonth() });
      }
    } else {
      const y = parseInt(calendarMode, 10) || todayInfo.year;
      for (let m = 0; m < 12; m++) {
        list.push({ year: y, month0: m });
      }
    }
    return list;
  }, [calendarMode, todayInfo.year, todayInfo.month0]);

  // Summary metrics for the currently displayed calendar year / 12-month window
  const calendarSummary = useMemo(() => {
    let activeDays = 0;
    let totalItems = 0;
    let totalBytes = 0;
    let maxDayCount = 0;
    let busiestDay: DayActivity | null = null;

    const monthKeys = new Set(calendarMonths.map((m) => `${m.year}-${pad2(m.month0 + 1)}`));
    for (const [dayKey, act] of stats.dayMap.entries()) {
      if (dayKey > todayInfo.key) continue;
      if (!monthKeys.has(dayKey.slice(0, 7))) continue;
      activeDays++;
      totalItems += act.count;
      totalBytes += act.bytes;
      if (act.count > maxDayCount) {
        maxDayCount = act.count;
        busiestDay = act;
      }
    }

    const first = calendarMonths[0];
    const last = calendarMonths[calendarMonths.length - 1];
    const rangeLabel =
      calendarMode === "rolling"
        ? `${MONTH_NAMES[first.month0].slice(0, 3)} ${first.year} – ${MONTH_NAMES[todayInfo.month0].slice(0, 3)} ${todayInfo.day}, ${todayInfo.year}`
        : Number(calendarMode) === todayInfo.year
        ? `Jan 1, ${todayInfo.year} – ${MONTH_NAMES[todayInfo.month0].slice(0, 3)} ${todayInfo.day}, ${todayInfo.year} (To Date)`
        : `Jan 1, ${last.year} – Dec 31, ${last.year}`;

    return { activeDays, totalItems, totalBytes, maxDayCount, busiestDay, rangeLabel };
  }, [calendarMonths, calendarMode, stats.dayMap, todayInfo]);

  const quickYears = stats.availableYearsDesc.slice(0, 3);
  const olderYears = stats.availableYearsDesc.slice(3);

  const pct = (n: number) =>
    stats.activeCount === 0 ? "0% of library" : `${Math.round((n / stats.activeCount) * 100)}% of library`;

  const handleSelectYearFromGraph = useCallback((year: string) => {
    setCalendarMode(year);
    calendarSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);

  return (
    <div className="p-6 overflow-y-auto h-full space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-blue-400" /> Photo &amp; Library Analytics
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Upload activity calendar, yearly trends, system storage capacity, cameras, and lenses
          </p>
        </div>
      </div>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Total Items", val: stats.activeCount.toLocaleString(), sub: formatBytes(stats.totalBytes) },
          { label: "RAW Files", val: stats.rawCount.toLocaleString(), sub: pct(stats.rawCount) },
          { label: "Standard Photos", val: stats.stdPhotoCount.toLocaleString(), sub: pct(stats.stdPhotoCount) },
          { label: "Videos", val: stats.videoCount.toLocaleString(), sub: pct(stats.videoCount) },
        ].map((c) => (
          <div key={c.label} className="p-4 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)]">
            <div className="text-xs text-[var(--text-secondary)]">{c.label}</div>
            <div className="text-2xl font-bold mt-1">{c.val}</div>
            <div className="text-[11px] text-[var(--text-muted)] mt-1">{c.sub}</div>
          </div>
        ))}
      </div>

      {/* ================= SYSTEM STORAGE & ESTIMATED PHOTO CAPACITY ================= */}
      <div className="p-5 rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-emerald-400" />
              System Storage &amp; Photo Capacity
              {storageIsPreview && (
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                  Preview Estimate
                </span>
              )}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Remaining disk space across your system and estimated number of additional photos you can store
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {systemStorage && systemStorage.drives.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setSelectedDriveScope("all")}
                  className={`px-2.5 py-1 rounded-lg border transition ${
                    selectedDriveScope === "all"
                      ? "bg-blue-600/20 border-blue-500/50 text-blue-400 font-semibold"
                      : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  All Drives
                </button>
                {storageView?.hasLibSubset && (
                  <button
                    type="button"
                    onClick={() => setSelectedDriveScope("library")}
                    className={`px-2.5 py-1 rounded-lg border transition ${
                      selectedDriveScope === "library"
                        ? "bg-emerald-600/20 border-emerald-500/50 text-emerald-400 font-semibold"
                        : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    Library Drives
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={loadSystemStorage}
              disabled={storageLoading}
              title="Refresh system storage"
              className="p-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${storageLoading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {storageLoading && !storageView ? (
          <div className="py-6 text-center text-xs text-[var(--text-secondary)]">
            Checking available system storage...
          </div>
        ) : !storageView ? (
          <div className="py-6 text-center text-xs text-[var(--text-secondary)]">
            Unable to read system storage right now. Click refresh to retry.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Remaining System Storage Block */}
              <div className="lg:col-span-7 p-4 rounded-xl bg-[var(--bg-elevated)]/70 border border-[var(--border-subtle)] flex flex-col justify-between gap-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                      Remaining System Storage · {storageView.scopeLabel}
                    </div>
                    <div className="text-3xl font-bold mt-1 text-emerald-400 tracking-tight">
                      {formatBytes(storageView.availableBytes)}
                      <span className="text-sm font-medium text-[var(--text-secondary)] ml-2">free</span>
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-1">
                      {formatBytes(storageView.usedBytes)} used of {formatBytes(storageView.totalBytes)} total
                      {stats.totalBytes > 0 && (
                        <>
                          {" · "}Photo library uses{" "}
                          <span className="font-semibold text-[var(--text-primary)]">
                            {formatBytes(stats.totalBytes)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 shrink-0">
                    {storageView.freePct}% Free
                  </span>
                </div>

                {/* Stacked Usage Bar */}
                <div className="space-y-1.5">
                  <div className="h-3 w-full rounded-full bg-emerald-500/15 border border-emerald-500/25 overflow-hidden flex">
                    {storageView.librarySharePct > 0 && (
                      <div
                        className="h-full bg-blue-500 transition-all duration-700"
                        style={{ width: `${Math.max(1, storageView.librarySharePct)}%` }}
                        title={`Photo Library: ${formatBytes(stats.totalBytes)}`}
                      />
                    )}
                    {storageView.usedPct - storageView.librarySharePct > 0 && (
                      <div
                        className="h-full bg-zinc-500/65 transition-all duration-700"
                        style={{
                          width: `${Math.max(0, storageView.usedPct - storageView.librarySharePct)}%`,
                        }}
                        title={`Other System Files: ${formatBytes(
                          Math.max(0, storageView.usedBytes - stats.totalBytes)
                        )}`}
                      />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-muted)]">
                    <span className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-blue-500" />
                      Photo Library ({formatBytes(stats.totalBytes)})
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-zinc-500/75" />
                      Other Used ({formatBytes(Math.max(0, storageView.usedBytes - stats.totalBytes))})
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-400" />
                      Available ({formatBytes(storageView.availableBytes)})
                    </span>
                  </div>
                </div>
              </div>

              {/* Estimated Photo Capacity Block */}
              <div className="lg:col-span-5 p-4 rounded-xl bg-gradient-to-br from-emerald-500/10 via-[var(--bg-elevated)]/70 to-blue-500/10 border border-emerald-500/30 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-emerald-400 flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5" /> Approx. Photos You Can Store
                  </div>
                  <div
                    className="text-3xl font-bold mt-1 tracking-tight"
                    title={`${storageView.approxPhotos.toLocaleString()} estimated photos`}
                  >
                    {formatApproxCapacity(storageView.approxPhotos)}
                    <span className="text-sm font-medium text-[var(--text-secondary)] ml-2">photos</span>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-1">
                    {storageView.hasPhotos
                      ? `Based on your library average (${formatBytes(storageView.avgPhotoBytes)} / photo)`
                      : `Estimated at ${formatBytes(storageView.avgPhotoBytes)} per standard photo`}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div className="p-2.5 rounded-lg bg-[var(--bg-panel)]/85 border border-[var(--border-subtle)]">
                    <div className="text-[10px] text-[var(--text-muted)] font-medium">Standard (JPEG)</div>
                    <div
                      className="text-sm font-bold text-blue-400 mt-0.5"
                      title={`${storageView.approxStdPhotos.toLocaleString()} standard photos`}
                    >
                      {formatApproxCapacity(storageView.approxStdPhotos)}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">
                      {storageView.hasStd ? "your avg " : "est. "}
                      {formatBytes(storageView.avgStdBytes)}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--bg-panel)]/85 border border-[var(--border-subtle)]">
                    <div className="text-[10px] text-[var(--text-muted)] font-medium">RAW Photos</div>
                    <div
                      className="text-sm font-bold text-amber-400 mt-0.5"
                      title={`${storageView.approxRawPhotos.toLocaleString()} RAW photos`}
                    >
                      {formatApproxCapacity(storageView.approxRawPhotos)}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">
                      {storageView.hasRaw ? "your avg " : "est. "}
                      {formatBytes(storageView.avgRawBytes)}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Per-Drive Breakdown */}
            {systemStorage && systemStorage.drives.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {systemStorage.drives.map((drv) => {
                  const usedRatio =
                    drv.totalBytes > 0 ? Math.min(100, Math.round((drv.usedBytes / drv.totalBytes) * 100)) : 0;
                  const drvApproxPhotos = Math.floor(drv.availableBytes / storageView.avgPhotoBytes);
                  const isSelected = selectedDriveScope === drv.id;
                  return (
                    <button
                      key={drv.id}
                      type="button"
                      onClick={() =>
                        setSelectedDriveScope((cur) => (cur === drv.id ? "all" : drv.id))
                      }
                      className={`text-left p-3 rounded-xl border transition space-y-1.5 ${
                        isSelected
                          ? "bg-blue-600/12 border-blue-500/60"
                          : "bg-[var(--bg-elevated)]/45 border-[var(--border-subtle)] hover:border-blue-500/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold truncate flex items-center gap-1.5">
                          <HardDrive className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                          <span className="truncate">{drv.label}</span>
                        </span>
                        {drv.isLibraryDrive && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-semibold shrink-0">
                            Library
                          </span>
                        )}
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[var(--bg-panel)] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            usedRatio >= 90
                              ? "bg-rose-500"
                              : usedRatio >= 75
                              ? "bg-amber-500"
                              : "bg-emerald-500"
                          }`}
                          style={{ width: `${usedRatio}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                        <span>
                          <span className="font-semibold text-[var(--text-primary)]">
                            {formatBytes(drv.availableBytes)}
                          </span>{" "}
                          free / {formatBytes(drv.totalBytes)}
                        </span>
                        <span className="text-emerald-400 font-medium">
                          {formatApproxCapacity(drvApproxPhotos)} photos
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* ================= ANIMATED YEARLY LINE GRAPH ================= */}
      <YearlyAnimatedLineGraph
        data={stats.yearlySeries}
        totalLibraryBytes={stats.totalBytes}
        onSelectYear={handleSelectYearFromGraph}
      />

      {/* ================= FULL-YEAR ACTIVITY CALENDAR (TO DATE) ================= */}
      <div
        ref={calendarSectionRef}
        className="p-5 rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-2">
              <CalendarDays className="w-4 h-4 text-emerald-400" />
              Full-Year Upload Calendar
              <span className="text-[11px] font-normal text-[var(--text-secondary)]">
                ({calendarSummary.rangeLabel})
              </span>
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Green days mark dates with uploaded photos or videos — click any green date to jump directly to those
              photos in the Timeline.
            </p>
          </div>

          {/* Range / Year Switcher */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setCalendarMode("rolling")}
              className={`px-2.5 py-1 rounded-lg border transition ${
                calendarMode === "rolling"
                  ? "bg-emerald-600/20 border-emerald-500/60 text-emerald-400 font-semibold"
                  : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Past 12 Months (To Date)
            </button>
            {quickYears.map((y) => (
              <button
                key={y}
                type="button"
                onClick={() => setCalendarMode(y)}
                className={`px-2.5 py-1 rounded-lg border transition ${
                  calendarMode === y
                    ? "bg-emerald-600/20 border-emerald-500/60 text-emerald-400 font-semibold"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {Number(y) === todayInfo.year ? `${y} (YTD)` : y}
              </button>
            ))}
            {olderYears.length > 0 && (
              <select
                value={olderYears.includes(calendarMode) ? calendarMode : ""}
                onChange={(e) => {
                  if (e.target.value) setCalendarMode(e.target.value);
                }}
                className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2 py-1 text-xs outline-none text-[var(--text-secondary)]"
                title="Select an earlier year"
              >
                <option value="">Earlier...</option>
                {olderYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Summary & Live Hover Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-elevated)]/65 border border-[var(--border-subtle)] text-xs min-h-[38px]">
          {hoveredDay ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 shrink-0" />
              <span className="font-semibold">{formatReadableDay(hoveredDay.dayKey)}</span>
              <span className="text-[var(--text-secondary)]">
                ·{" "}
                {hoveredDay.photoCount > 0
                  ? `${hoveredDay.photoCount.toLocaleString()} photo${hoveredDay.photoCount === 1 ? "" : "s"}`
                  : ""}
                {hoveredDay.photoCount > 0 && hoveredDay.videoCount > 0 ? ", " : ""}
                {hoveredDay.videoCount > 0
                  ? `${hoveredDay.videoCount.toLocaleString()} video${hoveredDay.videoCount === 1 ? "" : "s"}`
                  : ""}{" "}
                ({formatBytes(hoveredDay.bytes)})
              </span>
              <span className="text-emerald-400 font-medium">· Click to jump to Timeline →</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 text-[var(--text-secondary)]">
              <span>
                <strong className="text-emerald-400">{calendarSummary.activeDays.toLocaleString()}</strong> active{" "}
                {calendarSummary.activeDays === 1 ? "day" : "days"}
              </span>
              <span>·</span>
              <span>
                <strong className="text-[var(--text-primary)]">{calendarSummary.totalItems.toLocaleString()}</strong>{" "}
                {calendarSummary.totalItems === 1 ? "item" : "items"} ({formatBytes(calendarSummary.totalBytes)})
              </span>
              {calendarSummary.busiestDay && (
                <>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() => onJumpToDate?.(calendarSummary.busiestDay!.dayKey)}
                    className="text-emerald-400 hover:underline font-medium"
                  >
                    Busiest: {formatReadableDay(calendarSummary.busiestDay.dayKey)} (
                    {calendarSummary.busiestDay.count.toLocaleString()})
                  </button>
                </>
              )}
              {calendarSummary.activeDays === 0 &&
                stats.latestActiveYear &&
                calendarMode !== stats.latestActiveYear && (
                  <>
                    <span>·</span>
                    <button
                      type="button"
                      onClick={() => setCalendarMode(stats.latestActiveYear!)}
                      className="text-blue-400 hover:underline font-medium"
                    >
                      Jump calendar to {stats.latestActiveYear} →
                    </button>
                  </>
                )}
            </div>
          )}

          {/* Legend */}
          <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] shrink-0">
            <span>None</span>
            <span className="w-3 h-3 rounded-[3px] bg-[var(--bg-panel)] border border-[var(--border-subtle)]" />
            <span className="ml-1">Uploaded:</span>
            <span className="w-3 h-3 rounded-[3px] bg-emerald-400" title="1–4 items" />
            <span className="w-3 h-3 rounded-[3px] bg-emerald-500" title="Moderate activity" />
            <span className="w-3 h-3 rounded-[3px] bg-emerald-600" title="High activity" />
            <span className="w-3 h-3 rounded-[3px] bg-emerald-700" title="Peak activity" />
          </div>
        </div>

        {/* 12-Month Calendar Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {calendarMonths.map(({ year, month0 }) => {
            const firstWeekday = new Date(year, month0, 1).getDay();
            const daysInMonth = new Date(year, month0 + 1, 0).getDate();
            let monthItems = 0;
            let monthActiveDays = 0;
            for (let d = 1; d <= daysInMonth; d++) {
              const dk = makeDayKey(year, month0, d);
              if (dk <= todayInfo.key) {
                const hit = stats.dayMap.get(dk);
                if (hit) {
                  monthItems += hit.count;
                  monthActiveDays++;
                }
              }
            }

            const cells: Array<{ day: number | null; dayKey?: string }> = [];
            for (let pad = 0; pad < firstWeekday; pad++) cells.push({ day: null });
            for (let d = 1; d <= daysInMonth; d++) {
              cells.push({ day: d, dayKey: makeDayKey(year, month0, d) });
            }

            return (
              <div
                key={`${year}-${month0}`}
                className="p-3 rounded-xl bg-[var(--bg-elevated)]/45 border border-[var(--border-subtle)] space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold">
                    {MONTH_NAMES[month0]} <span className="text-[var(--text-muted)] font-normal">{year}</span>
                  </span>
                  {monthItems > 0 ? (
                    <span
                      className="text-[10px] font-semibold text-emerald-400"
                      title={`${monthActiveDays} active day(s), ${monthItems.toLocaleString()} item(s)`}
                    >
                      {monthItems.toLocaleString()} {monthItems === 1 ? "item" : "items"}
                    </span>
                  ) : (
                    <span className="text-[10px] text-[var(--text-muted)]">—</span>
                  )}
                </div>

                {/* Weekday Header */}
                <div className="grid grid-cols-7 gap-1 text-center text-[9px] font-semibold text-[var(--text-muted)]">
                  {WEEKDAY_LETTERS.map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>

                {/* Days Grid */}
                <div className="grid grid-cols-7 gap-1">
                  {cells.map((cell, idx) => {
                    if (cell.day == null || !cell.dayKey) {
                      return <div key={`empty-${idx}`} className="h-6" />;
                    }
                    const dk = cell.dayKey;
                    const isFuture = dk > todayInfo.key;
                    const isToday = dk === todayInfo.key;
                    const activity = isFuture ? undefined : stats.dayMap.get(dk);
                    const hasUploads = Boolean(activity && activity.count > 0);

                    if (hasUploads && activity) {
                      const greenCls = getGreenDayStyle(activity.count, calendarSummary.maxDayCount);
                      return (
                        <button
                          key={dk}
                          type="button"
                          onClick={() => onJumpToDate?.(dk)}
                          onMouseEnter={() => setHoveredDay(activity)}
                          onMouseLeave={() => setHoveredDay((cur) => (cur?.dayKey === dk ? null : cur))}
                          title={`${formatReadableDay(dk)} — ${activity.count.toLocaleString()} item${
                            activity.count === 1 ? "" : "s"
                          } (${formatBytes(activity.bytes)}). Click to view in Timeline.`}
                          className={`h-6 w-full rounded-md text-[10px] flex items-center justify-center cursor-pointer transition-transform hover:scale-110 ${greenCls} ${
                            isToday ? "ring-2 ring-blue-400 ring-offset-1 ring-offset-[var(--bg-panel)]" : ""
                          }`}
                        >
                          {cell.day}
                        </button>
                      );
                    }

                    return (
                      <div
                        key={dk}
                        title={
                          isFuture
                            ? `${formatReadableDay(dk)} (Upcoming)`
                            : `${formatReadableDay(dk)} — No uploads`
                        }
                        className={`h-6 w-full rounded-md text-[10px] flex items-center justify-center select-none ${
                          isFuture
                            ? "text-[var(--text-muted)] opacity-25"
                            : "bg-[var(--bg-panel)]/70 text-[var(--text-muted)]"
                        } ${
                          isToday
                            ? "ring-2 ring-blue-400 ring-offset-1 ring-offset-[var(--bg-panel)] font-bold text-blue-400"
                            : ""
                        }`}
                      >
                        {cell.day}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ================= CAMERAS & LENSES ================= */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
            <Camera className="w-4 h-4" /> Cameras
          </h3>
          {stats.byCamera.length === 0 ? (
            <div className="text-xs text-[var(--text-muted)] py-3">No camera data yet.</div>
          ) : (
            stats.byCamera.map(([name, count]) => (
              <div key={name} className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="truncate pr-2">{name}</span>
                  <span className="text-[var(--text-secondary)]">{count.toLocaleString()}</span>
                </div>
                <div className="h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                  <div
                    className="h-full bg-blue-500 rounded-full"
                    style={{ width: `${Math.max(6, (count / Math.max(1, stats.activeCount)) * 100)}%` }}
                  />
                </div>
              </div>
            ))
          )}
        </div>

        <div className="p-4 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Lenses
          </h3>
          {stats.byLens.length === 0 ? (
            <div className="text-xs text-[var(--text-muted)] py-3">No lens data yet.</div>
          ) : (
            stats.byLens.map(([name, count]) => (
              <div key={name} className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="truncate pr-2">{name}</span>
                  <span className="text-[var(--text-secondary)]">{count.toLocaleString()}</span>
                </div>
                <div className="h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 rounded-full"
                    style={{ width: `${Math.max(6, (count / Math.max(1, stats.activeCount)) * 100)}%` }}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
