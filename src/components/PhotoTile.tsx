import React from "react";
import { Heart, Layers, Play, Star } from "lucide-react";
import { Asset, GridLayout } from "../types";
import { formatBytes, formatDuration, getAssetMediaUrl } from "../lib/api";

interface PhotoTileProps {
  asset: Asset;
  selected: boolean;
  gridLayout: GridLayout;
  thumbSize: number;
  groupBursts: boolean;
  showQualityBadges: boolean;
  onClick: (asset: Asset, e: React.MouseEvent) => void;
  onDoubleClick: (asset: Asset) => void;
}

export const PhotoTile: React.FC<PhotoTileProps> = React.memo(
  ({
    asset: a,
    selected,
    gridLayout,
    thumbSize,
    groupBursts,
    showQualityBadges,
    onClick,
    onDoubleClick,
  }) => {
    const ratio = a.width && a.height ? a.width / a.height : 1.5;
    const justifiedHeight = Math.round(thumbSize * 0.72);
    const justifiedWidth = Math.round(justifiedHeight * ratio);

    return (
      <div
        onClick={(e) => onClick(a, e)}
        onDoubleClick={() => onDoubleClick(a)}
        style={
          gridLayout === "justified"
            ? { height: `${justifiedHeight}px`, width: `${justifiedWidth}px`, flexGrow: ratio }
            : { aspectRatio: "1 / 1" }
        }
        className={`photo-tile group relative rounded-lg overflow-hidden bg-black/40 cursor-pointer border-2 ${
          selected ? "border-blue-500 ring-2 ring-blue-500/30" : "border-transparent hover:border-white/30"
        }`}
      >
        <img
          src={getAssetMediaUrl(a, "thumb")}
          alt={a.fileName}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="w-full h-full object-cover"
        />

        {/* Burst Count Badge (F13) */}
        {groupBursts && a.burstGroupId && (a.burstCount || 0) > 1 && (
          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-bold flex items-center gap-1">
            <Layers className="w-3 h-3 text-blue-400" /> {a.burstCount}
          </span>
        )}

        {/* Video Duration Badge (F21) */}
        {a.mediaType === "video" && (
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
            {formatBytes(a.fileSizeBytes)} · {a.width}×{a.height}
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
    prev.gridLayout === next.gridLayout &&
    prev.thumbSize === next.thumbSize &&
    prev.groupBursts === next.groupBursts &&
    prev.showQualityBadges === next.showQualityBadges
);
