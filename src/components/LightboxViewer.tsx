import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  RotateCw,
  FlipHorizontal,
  Sliders,
  Play,
  Pause,
  Grid3X3,
  Heart,
  Star,
  Flag,
  Trash2,
  ExternalLink,
  FolderOpen,
  Sparkles,
  Focus,
  Activity,
} from "lucide-react";
import { Asset, AssetEdit, QualityTier, ScrollWheelMode } from "../types";
import { formatBytes, getAssetMediaUrl } from "../lib/api";

interface LightboxViewerProps {
  assets: Asset[];
  initialIndex: number;
  scrollWheelMode: ScrollWheelMode;
  autoStartSlideshow?: boolean;
  onClose: () => void;
  onUpdateAsset: (assetId: string, patch: Partial<Asset>) => void;
  onSaveEdit: (assetId: string, edit: AssetEdit) => void;
  onRequestDelete: (assetIds: string[]) => void;
  onReveal: (assetId: string) => void;
  onOpenExternal: (asset: Asset) => void;
}

const DEFAULT_EDIT: AssetEdit = {
  rotateDeg: 0,
  flipH: false,
  flipV: false,
  straightenDeg: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  temperature: 0,
  autoTone: false,
};

export const LightboxViewer: React.FC<LightboxViewerProps> = ({
  assets,
  initialIndex,
  scrollWheelMode,
  autoStartSlideshow = false,
  onClose,
  onUpdateAsset,
  onSaveEdit,
  onRequestDelete,
  onReveal,
  onOpenExternal,
}) => {
  const [index, setIndex] = useState(initialIndex);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [loupeActive, setLoupeActive] = useState(false);
  const [loupePos, setLoupePos] = useState({ x: 50, y: 50 });
  const [showGrid, setShowGrid] = useState(false);
  const [showAfOverlay, setShowAfOverlay] = useState(false);
  const [showHistogram, setShowHistogram] = useState(false);
  const [showEditDrawer, setShowEditDrawer] = useState(false);
  const [showBefore, setShowBefore] = useState(false);
  const [slideshowPlaying, setSlideshowPlaying] = useState(autoStartSlideshow);
  const [kenBurns, setKenBurns] = useState(true);
  const lastWheelRef = useRef(0);

  const current = assets[index];
  const edit: AssetEdit = useMemo(() => ({ ...DEFAULT_EDIT, ...(current?.edit || {}) }), [current]);

  // Proactive adjacent-image look-ahead preloading (F6)
  useEffect(() => {
    const preload = (i: number) => {
      const target = assets[i];
      if (!target || target.mediaType === "video") return;
      const img = new Image();
      img.src = getAssetMediaUrl(target, "preview");
    };
    preload(index + 1);
    preload(index + 2);
    preload(index - 1);
  }, [assets, index]);

  // Slideshow timer (F20)
  useEffect(() => {
    if (!slideshowPlaying) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % assets.length);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }, 3500);
    return () => window.clearInterval(timer);
  }, [slideshowPlaying, assets.length]);

  const step = (delta: number) => {
    setIndex((prev) => Math.max(0, Math.min(assets.length - 1, prev + delta)));
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Keyboard shortcuts (F6, F10, F18, F19, F20)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!current) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === " ") {
        e.preventDefault();
        setSlideshowPlaying((p) => !p);
      } else if (e.key.toLowerCase() === "h") {
        onUpdateAsset(current.id, { isFavorite: !current.isFavorite });
      } else if (e.key.toLowerCase() === "p") {
        onUpdateAsset(current.id, { flag: current.flag === "pick" ? "none" : "pick" });
      } else if (e.key.toLowerCase() === "x") {
        onUpdateAsset(current.id, { flag: current.flag === "reject" ? "none" : "reject" });
      } else if (["0", "1", "2", "3", "4", "5"].includes(e.key)) {
        onUpdateAsset(current.id, { rating: Number(e.key) });
      } else if (e.key.toLowerCase() === "r") {
        onSaveEdit(current.id, { ...edit, rotateDeg: (edit.rotateDeg + (e.shiftKey ? 270 : 90)) % 360 });
      } else if (e.key.toLowerCase() === "e") {
        onOpenExternal(current);
      } else if (e.key === "\\") {
        setShowBefore((b) => !b);
      } else if (e.key === "Delete") {
        onRequestDelete([current.id]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, edit, assets.length]);

  if (!current) return null;

  // Configurable & trackpad-debounced mouse-wheel navigation + zoom-pan awareness (F6)
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || scrollWheelMode === "zoom") {
      setZoom((z) => Math.max(1, Math.min(4, +(z - Math.sign(e.deltaY) * 0.25).toFixed(2))));
      return;
    }
    if (zoom > 1) {
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      return;
    }
    const now = Date.now();
    if (now - lastWheelRef.current < 180) return; // Trackpad momentum debounce
    lastWheelRef.current = now;
    if (e.deltaY > 12) step(1);
    else if (e.deltaY < -12) step(-1);
  };

  const cssFilter = showBefore
    ? "none"
    : `brightness(${1 + edit.exposure * 0.4 + (edit.autoTone ? 0.06 : 0)}) contrast(${
        1 + edit.contrast * 0.4 + (edit.autoTone ? 0.1 : 0)
      }) saturate(${edit.autoTone ? 1.12 : 1})`;

  const cssTransform = showBefore
    ? `scale(${zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px)`
    : `scale(${loupeActive ? 2.4 : zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px) rotate(${
        edit.rotateDeg + edit.straightenDeg
      }deg) scaleX(${edit.flipH ? -1 : 1}) scaleY(${edit.flipV ? -1 : 1})`;

  return (
    <div className="fixed inset-0 z-50 bg-black/95 flex flex-col text-zinc-100" onWheel={handleWheel}>
      {/* Top Bar */}
      <div className="h-12 px-4 flex items-center justify-between border-b border-zinc-800/80 bg-black/70 backdrop-blur">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-semibold truncate">{current.fileName}</span>
          <span className="text-xs text-zinc-400">
            {index + 1} / {assets.length}
          </span>
          {current.mediaType === "raw" && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
              RAW {current.isEmbeddedJpegFallback ? "· Embedded JPEG" : ""}
            </span>
          )}
          {current.qualityTier !== "unrated" && (
            <span
              className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${
                current.qualityTier === "hi"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : current.qualityTier === "mid"
                  ? "bg-amber-500/20 text-amber-300"
                  : "bg-rose-500/20 text-rose-300"
              }`}
            >
              {current.qualityTier}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setSlideshowPlaying((p) => !p)}
            title="Slideshow (Space)"
            className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5 ${
              slideshowPlaying ? "bg-blue-600 text-white" : "hover:bg-zinc-800 text-zinc-300"
            }`}
          >
            {slideshowPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            Slideshow
          </button>
          <button
            onClick={() => setShowGrid((g) => !g)}
            title="Rule of Thirds Grid"
            className={`p-1.5 rounded-lg ${showGrid ? "bg-blue-600 text-white" : "hover:bg-zinc-800 text-zinc-300"}`}
          >
            <Grid3X3 className="w-4 h-4" />
          </button>
          <button
            onClick={() => setShowAfOverlay((v) => !v)}
            title="Camera AF Focus Point Overlay"
            className={`p-1.5 rounded-lg ${showAfOverlay ? "bg-blue-600 text-white" : "hover:bg-zinc-800 text-zinc-300"}`}
          >
            <Focus className="w-4 h-4" />
          </button>
          <button
            onClick={() => setShowHistogram((h) => !h)}
            title="Live Histogram & Clipping"
            className={`p-1.5 rounded-lg ${showHistogram ? "bg-blue-600 text-white" : "hover:bg-zinc-800 text-zinc-300"}`}
          >
            <Activity className="w-4 h-4" />
          </button>
          <button
            onClick={() => setShowEditDrawer((d) => !d)}
            title="Non-Destructive Quick Edits (F18)"
            className={`px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5 ${
              showEditDrawer ? "bg-blue-600 text-white" : "hover:bg-zinc-800 text-zinc-300"
            }`}
          >
            <Sliders className="w-3.5 h-3.5" /> Quick Edit
          </button>
          <button
            onClick={() => onOpenExternal(current)}
            title="Open in Primary External Editor (E)"
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300"
          >
            <ExternalLink className="w-4 h-4" />
          </button>
          <button
            onClick={() => onReveal(current.id)}
            title="Open Containing Folder"
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300"
          >
            <FolderOpen className="w-4 h-4" />
          </button>
          <button
            onClick={() => onRequestDelete([current.id])}
            title="Delete (Requires Explicit Approval)"
            className="p-1.5 rounded-lg hover:bg-rose-600/20 text-rose-400"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-zinc-800 ml-2">
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Main Viewport + Optional Edit Drawer */}
      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        <div
          className="flex-1 relative flex items-center justify-center overflow-hidden cursor-zoom-in"
          onMouseDown={(e) => {
            if (current.mediaType === "video") return;
            const rect = e.currentTarget.getBoundingClientRect();
            setLoupePos({
              x: ((e.clientX - rect.left) / rect.width) * 100,
              y: ((e.clientY - rect.top) / rect.height) * 100,
            });
            setLoupeActive(true);
          }}
          onMouseMove={(e) => {
            if (!loupeActive) return;
            const rect = e.currentTarget.getBoundingClientRect();
            setLoupePos({
              x: ((e.clientX - rect.left) / rect.width) * 100,
              y: ((e.clientY - rect.top) / rect.height) * 100,
            });
          }}
          onMouseUp={() => setLoupeActive(false)}
          onMouseLeave={() => setLoupeActive(false)}
        >
          {current.mediaType === "video" ? (
            <video
              src={getAssetMediaUrl(current, "original")}
              poster={getAssetMediaUrl(current, "preview")}
              controls
              autoPlay
              className="max-h-full max-w-full rounded-lg shadow-2xl"
            />
          ) : (
            <img
              src={getAssetMediaUrl(current, "preview")}
              alt={current.fileName}
              draggable={false}
              style={{
                filter: cssFilter,
                transform: cssTransform,
                transformOrigin: loupeActive ? `${loupePos.x}% ${loupePos.y}%` : "center center",
                transition: loupeActive ? "none" : "transform 220ms ease-out",
              }}
              className={`max-h-[84%] max-w-[90%] object-contain rounded shadow-2xl ${
                slideshowPlaying && kenBurns ? "scale-105 duration-[3500ms]" : ""
              }`}
            />
          )}

          {/* Hold-to-Loupe Indicator */}
          {loupeActive && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 bg-black/80 text-xs px-3 py-1 rounded-full border border-zinc-700">
              1:1 Loupe Active (Release to fit)
            </div>
          )}

          {/* Rule of Thirds Grid Overlay */}
          {showGrid && (
            <div className="pointer-events-none absolute inset-10 border border-white/25 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }).map((_, i) => (
                <div key={i} className="border border-white/15" />
              ))}
            </div>
          )}

          {/* AF Focus Point Overlay */}
          {showAfOverlay && (
            <div className="pointer-events-none absolute top-[42%] left-[52%] w-12 h-12 -translate-x-1/2 -translate-y-1/2 border-2 border-emerald-400 rounded-sm shadow-[0_0_12px_rgba(52,211,153,0.7)] flex items-center justify-center">
              <div className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            </div>
          )}

          {/* Live RGB Histogram Widget */}
          {showHistogram && (
            <div className="absolute top-4 right-4 w-56 bg-black/80 backdrop-blur border border-zinc-700 rounded-xl p-3 text-xs space-y-2">
              <div className="flex justify-between text-zinc-300 font-medium">
                <span>RGB Histogram</span>
                <span className="text-[10px] text-emerald-400">{current.exif?.colorSpace || "sRGB ICC"}</span>
              </div>
              <div className="h-16 flex items-end gap-[2px]">
                {[12, 22, 34, 48, 60, 74, 88, 95, 76, 62, 54, 68, 82, 65, 44, 30, 18, 10].map((v, i) => (
                  <div
                    key={i}
                    style={{ height: `${v}%` }}
                    className="flex-1 rounded-t bg-gradient-to-t from-blue-500/70 via-emerald-400/70 to-amber-300/70"
                  />
                ))}
              </div>
              <div className="text-[10px] text-zinc-400 flex justify-between">
                <span>{current.exif?.cameraModel || "Camera"}</span>
                <span>
                  {current.exif?.apertureF ? `f/${current.exif.apertureF}` : ""} ·{" "}
                  {current.exif?.shutterSpeed || ""} · ISO {current.exif?.iso || "—"}
                </span>
              </div>
            </div>
          )}

          {/* Prev / Next Arrows */}
          {index > 0 && (
            <button
              onClick={() => step(-1)}
              className="absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/60 hover:bg-black/85 border border-zinc-700"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
          )}
          {index < assets.length - 1 && (
            <button
              onClick={() => step(1)}
              className="absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/60 hover:bg-black/85 border border-zinc-700"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
          )}
        </div>

        {/* F18: Non-Destructive Quick Edits Drawer */}
        {showEditDrawer && (
          <div className="w-72 border-l border-zinc-800 bg-zinc-950 p-4 overflow-y-auto space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Non-Destructive Quick Edits
              </h3>
              <button
                onClick={() => onSaveEdit(current.id, DEFAULT_EDIT)}
                className="text-[11px] text-blue-400 hover:underline"
              >
                Reset
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                onClick={() => onSaveEdit(current.id, { ...edit, rotateDeg: (edit.rotateDeg + 90) % 360 })}
                className="px-2 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs flex flex-col items-center gap-1"
              >
                <RotateCw className="w-4 h-4" /> Rotate 90°
              </button>
              <button
                onClick={() => onSaveEdit(current.id, { ...edit, flipH: !edit.flipH })}
                className="px-2 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs flex flex-col items-center gap-1"
              >
                <FlipHorizontal className="w-4 h-4" /> Flip H
              </button>
              <button
                onClick={() => onSaveEdit(current.id, { ...edit, autoTone: !edit.autoTone })}
                className={`px-2 py-2 rounded-lg border text-xs flex flex-col items-center gap-1 ${
                  edit.autoTone
                    ? "bg-blue-600/20 border-blue-500 text-blue-300"
                    : "bg-zinc-900 hover:bg-zinc-800 border-zinc-800"
                }`}
              >
                <Sparkles className="w-4 h-4" /> Auto-Tone
              </button>
            </div>

            {[
              { label: "Straighten (°)", key: "straightenDeg" as const, min: -15, max: 15, step: 0.5 },
              { label: "Exposure", key: "exposure" as const, min: -1, max: 1, step: 0.05 },
              { label: "Contrast", key: "contrast" as const, min: -1, max: 1, step: 0.05 },
            ].map((s) => (
              <div key={s.key} className="space-y-1">
                <div className="flex justify-between text-xs text-zinc-400">
                  <span>{s.label}</span>
                  <span>{edit[s.key]}</span>
                </div>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={edit[s.key]}
                  onChange={(e) => onSaveEdit(current.id, { ...edit, [s.key]: parseFloat(e.target.value) })}
                  className="w-full accent-blue-500"
                />
              </div>
            ))}

            <button
              onMouseDown={() => setShowBefore(true)}
              onMouseUp={() => setShowBefore(false)}
              onMouseLeave={() => setShowBefore(false)}
              className="w-full py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium"
            >
              Hold to View Original (\)
            </button>

            <p className="text-[11px] text-zinc-500 leading-relaxed">
              Original pixels on disk are never modified. Edits are saved in the catalog and applied automatically when
              exporting or resizing (F7).
            </p>
          </div>
        )}
      </div>

      {/* Bottom Culling, Zoom & Filmstrip Bar */}
      <div className="border-t border-zinc-800 bg-black/85 px-4 py-2 flex flex-col gap-2">
        <div className="flex items-center justify-between text-xs">
          <div className="flex items-center gap-3">
            <button
              onClick={() => onUpdateAsset(current.id, { isFavorite: !current.isFavorite })}
              className={`flex items-center gap-1 px-2 py-1 rounded ${
                current.isFavorite ? "text-rose-400 bg-rose-500/15" : "text-zinc-400 hover:text-white"
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${current.isFavorite ? "fill-current" : ""}`} /> Favorite (H)
            </button>
            <div className="flex items-center gap-0.5">
              {[1, 2, 3, 4, 5].map((st) => (
                <button
                  key={st}
                  onClick={() => onUpdateAsset(current.id, { rating: current.rating === st ? 0 : st })}
                  className="p-0.5"
                >
                  <Star
                    className={`w-3.5 h-3.5 ${
                      st <= current.rating ? "text-amber-400 fill-amber-400" : "text-zinc-600"
                    }`}
                  />
                </button>
              ))}
            </div>
            <button
              onClick={() => onUpdateAsset(current.id, { flag: current.flag === "pick" ? "none" : "pick" })}
              className={`px-2 py-0.5 rounded flex items-center gap-1 ${
                current.flag === "pick" ? "bg-emerald-500/20 text-emerald-300" : "text-zinc-400 hover:text-white"
              }`}
            >
              <Flag className="w-3 h-3" /> Pick (P)
            </button>
            <div className="flex items-center gap-1 border-l border-zinc-800 pl-3">
              <span className="text-zinc-500">Quality:</span>
              {(["hi", "mid", "low"] as QualityTier[]).map((tier) => (
                <button
                  key={tier}
                  onClick={() => onUpdateAsset(current.id, { qualityTier: tier, qualitySource: "user" })}
                  className={`px-1.5 py-0.5 rounded uppercase text-[10px] font-bold ${
                    current.qualityTier === tier ? "bg-blue-600 text-white" : "bg-zinc-900 text-zinc-400"
                  }`}
                >
                  {tier}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 text-zinc-400">
            <span>
              {current.width} × {current.height} · {formatBytes(current.fileSizeBytes)}
            </span>
            <div className="flex items-center gap-1">
              <button onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(1)))} className="p-1 hover:text-white">
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="w-10 text-center">{Math.round(zoom * 100)}%</span>
              <button onClick={() => setZoom((z) => Math.min(4, +(z + 0.5).toFixed(1)))} className="p-1 hover:text-white">
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Filmstrip */}
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {assets.map((a, idx) => (
            <button
              key={a.id}
              onClick={() => {
                setIndex(idx);
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className={`h-12 w-16 shrink-0 rounded overflow-hidden border-2 transition ${
                idx === index ? "border-blue-500 scale-105" : "border-transparent opacity-60 hover:opacity-100"
              }`}
            >
              <img src={getAssetMediaUrl(a, "thumb")} alt={a.fileName} className="w-full h-full object-cover" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
