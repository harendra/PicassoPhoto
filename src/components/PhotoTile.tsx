import React, { useEffect, useState } from "react";
import { Film, Heart, Image as ImageIcon, Layers, Play, Star } from "lucide-react";
import { Asset } from "../types";
import { formatBytes, formatDuration, getAssetMediaUrl, onThumbReady } from "../lib/api";

interface PhotoTileProps {
  asset: Asset;
  selected: boolean;
  width: number;
  height: number;
  groupBursts: boolean;
  showQualityBadges: boolean;
  onClick: (asset: Asset, e: React.MouseEvent) => void;
  onDoubleClick: (asset: Asset) => void;
}

export const PhotoTile: React.FC<PhotoTileProps> = React.memo(
  ({
    asset: a,
    selected,
    width,
    height,
    groupBursts,
    showQualityBadges,
    onClick,
    onDoubleClick,
  }) => {
    const isVideo = a.mediaType === "video";
    const baseSrc = isVideo ? "" : getAssetMediaUrl(a, "thumb");
    const [retryCount, setRetryCount] = useState(0);
    const [backfillBump, setBackfillBump] = useState(0);
    const [status, setStatus] = useState<"loading" | "loaded" | "error">(isVideo || !baseSrc ? "error" : "loading");

    useEffect(() => {
      setRetryCount(0);
      setBackfillBump(0);
      setStatus(isVideo || !baseSrc ? "error" : "loading");
    }, [a.id, isVideo, baseSrc]);

    // Subscribe to background Phase-2 / startup thumbnail backfill ONLY when this tile isn't loaded yet
    useEffect(() => {
      if (isVideo || !baseSrc || status === "loaded") return;
      return onThumbReady(a.id, () => {
        setBackfillBump((n) => n + 1);
        setStatus("loading");
      });
    }, [a.id, isVideo, baseSrc, status]);

    // Bounded automatic retry on transient errors (e.g., during heavy scan I/O contention)
    useEffect(() => {
      if (isVideo || !baseSrc || status !== "error" || retryCount >= 2) return;
      const delayMs = retryCount === 0 ? 900 : 2500;
      const timer = window.setTimeout(() => {
        setRetryCount((c) => c + 1);
        setStatus("loading");
      }, delayMs);
      return () => window.clearTimeout(timer);
    }, [isVideo, baseSrc, status, retryCount]);

    const src =
      baseSrc && (retryCount > 0 || backfillBump > 0)
        ? `${baseSrc}${baseSrc.includes("?") ? "&" : "?"}r=${retryCount}&v=${backfillBump}`
        : baseSrc;

    const ext = a.fileName.split(".").pop()?.toUpperCase() || a.mediaType.toUpperCase();

    return (
      <div
        onClick={(e) => onClick(a, e)}
        onDoubleClick={() => onDoubleClick(a)}
        style={{ width: `${width}px`, height: `${height}px` }}
        className={`photo-tile group relative shrink-0 rounded-lg overflow-hidden bg-[var(--bg-elevated)] cursor-pointer border-2 ${
          selected ? "border-blue-500 ring-2 ring-blue-500/30" : "border-transparent hover:border-white/30"
        }`}
      >
        {/* Subtle shimmer skeleton while thumbnail loads (never shows broken-link icon) */}
        {status === "loading" && (
          <div className="absolute inset-0 bg-gradient-to-br from-zinc-800/70 via-zinc-900/80 to-zinc-800/70 animate-pulse" />
        )}

        {/* Styled fallback card for Videos or unsupported/offline images (zero ugly browser broken-image icon!) */}
        {status === "error" && (
          <div
            className={`absolute inset-0 flex flex-col items-center justify-center p-2 text-center ${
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

        {/* Actual Thumbnail Image — hidden until decoded, fades in smoothly */}
        {!isVideo && src && status !== "error" && (
          <img
            src={src}
            alt=""
            decoding="async"
            draggable={false}
            onLoad={() => setStatus("loaded")}
            onError={() => setStatus("error")}
            className={`w-full h-full object-cover transition-opacity duration-150 ${
              status === "loaded" ? "opacity-100" : "opacity-0"
            }`}
          />
        )}

        {/* Burst Count Badge (F13) */}
        {groupBursts && a.burstGroupId && (a.burstCount || 0) > 1 && (
          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-bold flex items-center gap-1">
            <Layers className="w-3 h-3 text-blue-400" /> {a.burstCount}
          </span>
        )}

        {/* Video Duration Badge (F21) */}
        {isVideo && (
          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold flex items-center gap-1">
            <Play className="w-2.5 h-2.5 fill-current" /> {formatDuration(a.durationMs)}
          </span>
        )}

        {/* Optional Quality Badge (F14) */}
        {showQualityBadges && a.qualityTier !== "unrated" && (
          <span
            className={`absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded text-[9px] uppercase font-bold ${
              a.qualityTier === "hi"
                ? "bg-emerald-600/90 text-white"
                : a.qualityTier === "mid"
                ? "bg-amber-500/90 text-black"
                : "bg-rose-600/90 text-white"
            }`}
          >
            {a.qualityTier}
          </span>
        )}

        {/* Favorite & Rating indicators */}
        <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1">
          {a.isFavorite && <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-400 drop-shadow" />}
          {a.rating > 0 && (
            <span className="px-1 rounded bg-black/65 text-amber-300 text-[9px] font-bold flex items-center gap-0.5">
              <Star className="w-2.5 h-2.5 fill-current" /> {a.rating}
            </span>
          )}
        </div>

        {/* Hover Quick-Info Overlay */}
        <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-100 absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/90 via-black/65 to-transparent text-white text-[10px] leading-snug">
          <div className="font-semibold truncate">{a.fileName}</div>
          <div className="text-zinc-300 truncate">
            {formatBytes(a.fileSizeBytes)}
            {a.width > 0 && a.height > 0 ? ` · ${a.width}×${a.height}` : ""}
          </div>
          <div className="text-zinc-400 truncate">
            {a.exif?.cameraModel || a.mediaType.toUpperCase()}
            {a.exif?.lensModel ? ` · ${a.exif.lensModel}` : ""}
          </div>
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.asset === next.asset &&
    prev.selected === next.selected &&
    prev.width === next.width &&
    prev.height === next.height &&
    prev.groupBursts === next.groupBursts &&
    prev.showQualityBadges === next.showQualityBadges
);
