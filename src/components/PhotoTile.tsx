import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CloudUpload, Film, Flag, Heart, Image as ImageIcon, Layers, Play, Star, X } from "lucide-react";
import { Asset } from "../types";
import { backupProviderLabel, formatBytes, formatDuration, formatExifText, getAssetMediaUrl, onThumbReady } from "../lib/api";
import { CloudBackedUpIcon } from "./CloudBackupIcons";

// Tracks asset IDs whose thumbnail has already loaded once in this session so re-mounted tiles
// (when scrolling back or switching views) render immediately from cache with zero shimmer/race.
const renderedThumbIds = new Set<string>();

interface PhotoTileProps {
  asset: Asset;
  selected: boolean;
  isBackingUp?: boolean;
  width: number;
  height: number;
  groupBursts: boolean;
  showQualityBadges: boolean;
  onClick: (asset: Asset, e: React.MouseEvent) => void;
  onDoubleClick: (asset: Asset) => void;
  onContextMenu?: (asset: Asset, e: React.MouseEvent) => void;
}

export const PhotoTile: React.FC<PhotoTileProps> = React.memo(
  ({
    asset: a,
    selected,
    isBackingUp = false,
    width,
    height,
    groupBursts,
    showQualityBadges,
    onClick,
    onDoubleClick,
    onContextMenu,
  }) => {
    const isVideo = a.mediaType === "video";
    const baseSrc = getAssetMediaUrl(a, "thumb");
    const imgRef = useRef<HTMLImageElement | null>(null);
    const prevIdRef = useRef<string>(a.id);

    const [retryCount, setRetryCount] = useState(0);
    const [backfillBump, setBackfillBump] = useState(0);
    const [status, setStatus] = useState<"loading" | "loaded" | "error">(() => {
      if (!baseSrc) return "error";
      return renderedThumbIds.has(a.id) ? "loaded" : "loading";
    });

    // Only reset state if this mounted component instance is ever reused for a DIFFERENT asset ID
    useEffect(() => {
      if (prevIdRef.current !== a.id) {
        prevIdRef.current = a.id;
        setRetryCount(0);
        setBackfillBump(0);
        if (!baseSrc) {
          setStatus("error");
        } else {
          setStatus(renderedThumbIds.has(a.id) ? "loaded" : "loading");
        }
      }
    }, [a.id, baseSrc]);

    // Immediately detect synchronously cached images (complete && naturalWidth > 0) before paint
    useLayoutEffect(() => {
      const img = imgRef.current;
      if (img && img.complete && img.naturalWidth > 0) {
        renderedThumbIds.add(a.id);
        if (status !== "loaded") {
          setStatus("loaded");
        }
      }
    }, [a.id, baseSrc, retryCount, backfillBump, status]);

    // Subscribe to background Phase-2 / startup thumbnail backfill ONLY when this tile isn't loaded yet
    useEffect(() => {
      if (!baseSrc || status === "loaded") return;
      return onThumbReady(a.id, () => {
        setBackfillBump((n) => n + 1);
        setStatus("loading");
      });
    }, [a.id, baseSrc, status]);

    // Bounded automatic retry on transient errors (e.g., during heavy scan I/O contention)
    useEffect(() => {
      if (!baseSrc || status !== "error" || retryCount >= 2) return;
      const delayMs = retryCount === 0 ? 800 : 2200;
      const timer = window.setTimeout(() => {
        setRetryCount((c) => c + 1);
        setStatus("loading");
      }, delayMs);
      return () => window.clearTimeout(timer);
    }, [baseSrc, status, retryCount]);

    const src =
      baseSrc && (retryCount > 0 || backfillBump > 0)
        ? `${baseSrc}${baseSrc.includes("?") ? "&" : "?"}r=${retryCount}&v=${backfillBump}`
        : baseSrc;

    const ext = a.fileName.split(".").pop()?.toUpperCase() || a.mediaType.toUpperCase();

    return (
      <div
        onClick={(e) => onClick(a, e)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClick(a);
        }}
        onContextMenu={(e) => onContextMenu?.(a, e)}
        style={{ width: `${width}px`, height: `${height}px` }}
        className={`photo-tile group relative shrink-0 rounded-lg overflow-hidden bg-[var(--bg-elevated)] cursor-pointer border-2 ${
          selected ? "border-blue-500 ring-2 ring-blue-500/30" : "border-transparent hover:border-white/30"
        } ${a.flag === "reject" ? "opacity-50" : ""}`}
      >
        {/* Subtle shimmer skeleton underneath while thumbnail loads (never covers a decoded image) */}
        {status === "loading" && (
          <div className="absolute inset-0 z-0 bg-gradient-to-br from-zinc-800/70 via-zinc-900/80 to-zinc-800/70 animate-pulse" />
        )}

        {/* Styled fallback card for Videos or unsupported/offline images (zero ugly browser broken-image icon!) */}
        {status === "error" && (
          <div
            className={`absolute inset-0 z-[1] flex flex-col items-center justify-center p-2 text-center ${
              isVideo
                ? "bg-gradient-to-br from-slate-900 via-teal-950/80 to-slate-950"
                : "bg-gradient-to-br from-zinc-800/90 via-zinc-900 to-zinc-950"
            }`}
          >
            <div
              className={`w-9 h-9 rounded-full flex items-center justify-center mb-1.5 border ${
                isVideo
                  ? "bg-teal-500/20 border-teal-400/40 text-teal-300"
                  : "bg-white/5 border-white/10 text-zinc-400"
              }`}
            >
              {isVideo ? <Film className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
            </div>
            <span className="text-[10px] font-bold tracking-wider uppercase text-zinc-300">{ext}</span>
            <span className="text-[9px] text-zinc-500 truncate max-w-full px-1 mt-0.5">{a.fileName}</span>
          </div>
        )}

        {/* Actual Thumbnail Image (both photos & videos!) — always visible so cached tiles render on frame 0 */}
        {src && status !== "error" && (
          <img
            ref={imgRef}
            src={src}
            alt=""
            decoding="async"
            draggable={false}
            onLoad={() => {
              renderedThumbIds.add(a.id);
              setStatus("loaded");
            }}
            onError={() => {
              renderedThumbIds.delete(a.id);
              setStatus("error");
            }}
            className="relative z-[1] w-full h-full object-cover"
          />
        )}

        {/* Subtle Center Play Button Indicator on Video Thumbnails */}
        {isVideo && status === "loaded" && (
          <div className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center">
            <div className="w-10 h-10 rounded-full bg-black/55 border border-white/25 backdrop-blur-[2px] flex items-center justify-center text-white shadow-lg group-hover:scale-110 transition-transform">
              <Play className="w-4 h-4 fill-current ml-0.5" />
            </div>
          </div>
        )}

        {/* Burst Count Badge (F13) */}
        {groupBursts && a.burstGroupId && (a.burstCount || 0) > 1 && (
          <span className="absolute top-1.5 left-1.5 z-[2] px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-bold flex items-center gap-1">
            <Layers className="w-3 h-3 text-blue-400" /> {a.burstCount}
          </span>
        )}

        {/* Video Total Playtime Badge (F21) */}
        {isVideo && (
          <span className="absolute top-1.5 left-1.5 z-[2] px-1.5 py-0.5 rounded bg-black/80 border border-white/10 text-white text-[10px] font-mono font-semibold flex items-center gap-1 shadow">
            <Play className="w-2.5 h-2.5 fill-current text-teal-300" /> {formatDuration(a.durationMs)}
          </span>
        )}

        {/* Optional Quality Badge (F14) */}
        {showQualityBadges && a.qualityTier !== "unrated" && (
          <span
            title={
              a.qualityReason ||
              a.aiFocusReason ||
              (a.qualityTier === "hi"
                ? "High focus quality"
                : a.qualityTier === "mid"
                ? "Medium focus quality"
                : "Low focus quality")
            }
            className={`absolute top-1.5 right-1.5 z-[2] px-1.5 py-0.5 rounded text-[9px] uppercase font-bold ${
              a.qualityTier === "hi"
                ? "bg-emerald-600/90 text-white"
                : a.qualityTier === "mid"
                ? "bg-amber-500/90 text-black"
                : "bg-rose-600/90 text-white"
            }`}
          >
            {a.qualityTier === "hi" ? "High" : a.qualityTier === "mid" ? "Med" : "Low"}
          </span>
        )}

        {/* Online Backup Status Indicator (Bottom-Left) */}
        {isBackingUp ? (
          <span
            title="Backing up online..."
            className="absolute bottom-1.5 left-1.5 z-[2] p-1 rounded-md bg-blue-600/85 border border-blue-400/50 text-white shadow animate-pulse flex items-center justify-center"
          >
            <CloudUpload className="w-3.5 h-3.5" />
          </span>
        ) : a.backupStatus === "cloud" ? (
          <span
            title={
              a.backupProvider
                ? `Online backup complete (${backupProviderLabel(a.backupProvider)})`
                : "Online backup complete"
            }
            className="absolute bottom-1.5 left-1.5 z-[2] p-1 rounded-md bg-black/75 border border-emerald-400/45 text-emerald-400 shadow flex items-center justify-center"
          >
            <CloudBackedUpIcon className="w-3.5 h-3.5" />
          </span>
        ) : null}

        {/* Subtle Culling Indicators (only shown when explicitly set) */}
        <div className="absolute bottom-1.5 right-1.5 z-[2] flex items-center gap-1">
          {a.colorLabel && (
            <span
              title={`${a.colorLabel} label`}
              className={`w-2.5 h-2.5 rounded-full ring-1 ring-black/70 shadow ${
                a.colorLabel === "red"
                  ? "bg-rose-500"
                  : a.colorLabel === "yellow"
                  ? "bg-amber-400"
                  : a.colorLabel === "green"
                  ? "bg-emerald-500"
                  : a.colorLabel === "blue"
                  ? "bg-sky-500"
                  : "bg-zinc-400"
              }`}
            />
          )}
          {a.flag === "pick" && (
            <span title="Picked" className="p-0.5 rounded bg-black/65 text-emerald-400 flex items-center justify-center">
              <Flag className="w-2.5 h-2.5 fill-current" />
            </span>
          )}
          {a.flag === "reject" && (
            <span title="Rejected" className="p-0.5 rounded bg-rose-600/85 text-white flex items-center justify-center">
              <X className="w-2.5 h-2.5" />
            </span>
          )}
          {a.isFavorite && <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-400 drop-shadow" />}
          {a.rating > 0 && (
            <span className="px-1 rounded bg-black/65 text-amber-300 text-[9px] font-bold flex items-center gap-0.5">
              <Star className="w-2.5 h-2.5 fill-current" /> {a.rating}
            </span>
          )}
        </div>

        {/* Hover Quick-Info Overlay */}
        <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-100 absolute inset-x-0 bottom-0 z-[3] p-2 bg-gradient-to-t from-black/90 via-black/65 to-transparent text-white text-[10px] leading-snug">
          <div className="font-semibold truncate">{a.fileName}</div>
          <div className="text-zinc-300 truncate">
            {formatBytes(a.fileSizeBytes)}
            {a.width > 0 && a.height > 0 ? ` · ${a.width}×${a.height}` : ""}
          </div>
          <div className="text-zinc-400 truncate">
            {formatExifText(a.exif?.cameraModel) || a.mediaType.toUpperCase()}
            {formatExifText(a.exif?.lensModel) ? ` · ${formatExifText(a.exif?.lensModel)}` : ""}
          </div>
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.asset === next.asset &&
    prev.selected === next.selected &&
    prev.isBackingUp === next.isBackingUp &&
    prev.width === next.width &&
    prev.height === next.height &&
    prev.groupBursts === next.groupBursts &&
    prev.showQualityBadges === next.showQualityBadges &&
    prev.onClick === next.onClick &&
    prev.onDoubleClick === next.onDoubleClick &&
    prev.onContextMenu === next.onContextMenu
);
