import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  X,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  RotateCw,
  FlipHorizontal,
  FlipVertical,
  Crop,
  Sliders,
  Play,
  Pause,
  Grid3X3,
  Heart,
  Star,
  Flag,
  Trash2,
  FolderOpen,
  Sparkles,
  CloudUpload,
  SkipForward,
} from "lucide-react";
import { Asset, AssetEdit, CloudBackupProvider, ColorLabel, QualityTier, SavedExternalProgram, ScrollWheelMode } from "../types";
import { backupProviderLabel, formatBytes, getAssetMediaUrl, isTauriRuntime } from "../lib/api";
import { COLOR_LABELS } from "../lib/smartAlbums";
import { OpenWithMenuItem } from "./OpenWithMenuItem";
import { CloudBackedUpIcon } from "./CloudBackupIcons";

interface LightboxViewerProps {
  assets: Asset[];
  initialIndex: number;
  scrollWheelMode: ScrollWheelMode;
  autoStartSlideshow?: boolean;
  autoAdvanceCulling?: boolean;
  onToggleAutoAdvance?: () => void;
  externalPrograms: SavedExternalProgram[];
  presetBackupProvider?: CloudBackupProvider | null;
  backingUpIdSet?: Set<string>;
  onClose: (lastAssetId?: string) => void;
  onUpdateAsset: (assetId: string, patch: Partial<Asset>) => void;
  onSaveEdit: (assetId: string, edit: AssetEdit) => void;
  onRequestDelete: (assetIds: string[]) => void;
  onReveal: (assetId: string) => void;
  onBackupAsset?: (assetId: string) => void;
  onOpenWithProgram: (assetIds: string[], program: SavedExternalProgram) => void;
  onChooseExternalProgram: (assetIds: string[]) => void;
  onRemoveExternalProgram: (programPath: string) => void;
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

// Bounded LRU cache of pre-decoded HTMLImageElements so Chromium keeps their decoded bitmaps hot in memory,
// enabling zero-blackout, single-frame atomic swaps when cycling images (just like FastStone Image Viewer).
const DECODED_PREVIEW_CACHE_MAX = 14;
const decodedPreviewCache = new Map<string, HTMLImageElement>();

function previewCacheKey(assetId: string, variant: "preview" | "actual_raw" = "preview"): string {
  return `${assetId}:${variant}`;
}

function cacheDecodedPreview(cacheKey: string, img: HTMLImageElement) {
  if (decodedPreviewCache.has(cacheKey)) {
    decodedPreviewCache.delete(cacheKey);
  }
  decodedPreviewCache.set(cacheKey, img);
  if (decodedPreviewCache.size > DECODED_PREVIEW_CACHE_MAX) {
    const oldestKey = decodedPreviewCache.keys().next().value;
    if (oldestKey !== undefined) {
      decodedPreviewCache.delete(oldestKey);
    }
  }
}

function loadAndDecodeImage(url: string): { promise: Promise<HTMLImageElement>; cancel: () => void } {
  const img = new Image();
  let cancelled = false;
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    img.onload = () => {
      if (cancelled) {
        reject(new Error("cancelled"));
        return;
      }
      if (typeof img.decode === "function") {
        img
          .decode()
          .then(() => {
            if (!cancelled) resolve(img);
            else reject(new Error("cancelled"));
          })
          .catch(() => {
            // decode() can reject on some formats even when onload succeeded; still usable
            if (!cancelled) resolve(img);
            else reject(new Error("cancelled"));
          });
      } else {
        resolve(img);
      }
    };
    img.onerror = () => reject(new Error("load failed"));
    img.src = url;
  });
  return {
    promise,
    cancel: () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
      img.src = "";
    },
  };
}

// Serialize native OS fullscreen toggles so rapid Enter/Esc never races Win32 setFullscreen(true)/(false)
let fullscreenQueue: Promise<void> = Promise.resolve();
function setNativeFullscreen(enabled: boolean): Promise<void> {
  fullscreenQueue = fullscreenQueue
    .catch(() => {})
    .then(async () => {
      try {
        if (isTauriRuntime()) {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const win = getCurrentWindow();
          const currentlyFull = await win.isFullscreen();
          if (currentlyFull !== enabled) {
            await win.setFullscreen(enabled);
          }
        } else if (enabled) {
          if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
            await document.documentElement.requestFullscreen();
          }
        } else if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
      } catch {
        // Ignore OS fullscreen restrictions
      }
    });
  return fullscreenQueue;
}

/**
 * True FastStone-style Full-Screen Photo Viewer:
 * - Enters native OS borderless fullscreen (covers taskbar & title bar completely)
 * - Image fills 100% of the screen on pure black with ZERO visible UI chrome by default
 * - Hovering top / bottom / side edges smoothly reveals floating controls (auto-hides on leave)
 * - Double-click or Esc / F11 exits fullscreen cleanly
 */
export const LightboxViewer: React.FC<LightboxViewerProps> = ({
  assets,
  initialIndex,
  scrollWheelMode,
  autoStartSlideshow = false,
  autoAdvanceCulling = false,
  onToggleAutoAdvance,
  externalPrograms,
  presetBackupProvider = null,
  backingUpIdSet,
  onClose,
  onUpdateAsset,
  onSaveEdit,
  onRequestDelete,
  onReveal,
  onBackupAsset,
  onOpenWithProgram,
  onChooseExternalProgram,
  onRemoveExternalProgram,
}) => {
  const [index, setIndex] = useState(initialIndex);
  const current = assets[index];
  // Default to instant embedded full-res JPEG (`preview`); press `A` on a RAW photo to toggle on-demand actual RAW decode.
  const [actualRawMode, setActualRawMode] = useState(false);
  const activeVariant: "preview" | "actual_raw" =
    current?.mediaType === "raw" && actualRawMode ? "actual_raw" : "preview";
  // Double-buffered display state: keeps the previously decoded image fully painted on screen
  // until the next image finishes offscreen decode(), guaranteeing ZERO blackout frames or flicker!
  const [displayed, setDisplayed] = useState<{
    assetId: string;
    src: string;
    isHighRes: boolean;
    variant: "thumb" | "preview" | "actual_raw";
  } | null>(() => {
    if (!current || current.mediaType === "video") return null;
    if (decodedPreviewCache.has(previewCacheKey(current.id, "preview"))) {
      return { assetId: current.id, src: getAssetMediaUrl(current, "preview"), isHighRes: true, variant: "preview" };
    }
    return { assetId: current.id, src: getAssetMediaUrl(current, "thumb"), isHighRes: false, variant: "thumb" };
  });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [loupeActive, setLoupeActive] = useState(false);
  const [loupePos, setLoupePos] = useState({ x: 50, y: 50 });
  const [showGrid, setShowGrid] = useState(false);
  const [showEditDrawer, setShowEditDrawer] = useState(false);
  const [showBefore, setShowBefore] = useState(false);
  const [slideshowPlaying, setSlideshowPlaying] = useState(autoStartSlideshow);

  // FastStone edge-reveal HUD states (all hidden by default for pure edge-to-edge viewing)
  const [hudZone, setHudZone] = useState<"none" | "top" | "bottom" | "left" | "right">("none");
  const [cursorHidden, setCursorHidden] = useState(false);
  const [viewerContextMenu, setViewerContextMenu] = useState<{ x: number; y: number } | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const lastWheelRef = useRef(0);
  const holdTimerRef = useRef<number | null>(null);
  const cancelActiveDecodeRef = useRef<(() => void) | null>(null);
  const cancelPreloadRef = useRef<(() => void) | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const closingRef = useRef(false);
  const currentIdRef = useRef<string | undefined>(current?.id);
  currentIdRef.current = current?.id;

  const edit: AssetEdit = useMemo(() => ({ ...DEFAULT_EDIT, ...(current?.edit || {}) }), [current]);
  const isCurrentHighResReady = Boolean(
    current && displayed?.assetId === current.id && displayed.isHighRes
  );
  const isCurrentVariantReady = Boolean(
    current && displayed?.assetId === current.id && displayed.isHighRes && displayed.variant === activeVariant
  );

  const cancelPreload = useCallback(() => {
    if (cancelPreloadRef.current) {
      cancelPreloadRef.current();
      cancelPreloadRef.current = null;
    }
  }, []);

  // Release HTML5 video decoder cleanly before unmounting to prevent WebView2 media-pipeline crashes
  const teardownVideo = useCallback(() => {
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
        v.removeAttribute("src");
        v.load();
      } catch {
        // Ignore teardown errors
      }
    }
  }, []);

  // Idempotent instant exit: abort pending decodes/preloads, release video, unmount immediately (<16ms), and exit OS fullscreen cleanly
  const handleClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    teardownVideo();
    if (cancelActiveDecodeRef.current) {
      cancelActiveDecodeRef.current();
      cancelActiveDecodeRef.current = null;
    }
    cancelPreload();
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
    setNativeFullscreen(false);
    onClose(currentIdRef.current);
  }, [cancelPreload, teardownVideo, onClose]);

  // Enter native OS fullscreen on mount, and guarantee exit on unmount
  useEffect(() => {
    setNativeFullscreen(true);
    return () => {
      teardownVideo();
      if (cancelActiveDecodeRef.current) {
        cancelActiveDecodeRef.current();
        cancelActiveDecodeRef.current = null;
      }
      cancelPreload();
      if (!closingRef.current) {
        closingRef.current = true;
        setNativeFullscreen(false);
      }
    };
  }, [cancelPreload, teardownVideo]);

  // Guarantee reliable autoplay whenever a video is opened or stepped into
  useEffect(() => {
    if (!current || current.mediaType !== "video") return;
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = 0;
    const playPromise = v.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        // If WebView2 autoplay policy blocks unmuted playback, fall back to muted autoplay so playback still starts immediately
        if (videoRef.current) {
          videoRef.current.muted = true;
          videoRef.current.play().catch(() => {});
        }
      });
    }
  }, [current]);

  // Double-buffered zero-blackout image loader:
  // Keeps the previous photo on screen with ZERO black flash while decoding the next photo offscreen via img.decode(),
  // then performs an atomic single-frame buffer swap onto the single persistent <img decoding="sync" />!
  useLayoutEffect(() => {
    if (cancelActiveDecodeRef.current) {
      cancelActiveDecodeRef.current();
      cancelActiveDecodeRef.current = null;
    }
    if (!current || current.mediaType === "video") return;

    const targetUrl = getAssetMediaUrl(current, activeVariant);
    const cacheKey = previewCacheKey(current.id, activeVariant);
    // Instant 0ms swap if already decoded in our hot LRU cache!
    if (decodedPreviewCache.has(cacheKey)) {
      setDisplayed({ assetId: current.id, src: targetUrl, isHighRes: true, variant: activeVariant });
      return;
    }

    let stale = false;
    const req = loadAndDecodeImage(targetUrl);
    cancelActiveDecodeRef.current = req.cancel;

    // Only show a decoded thumbnail fallback if default preview takes >90ms (skip when upgrading preview -> actual_raw
    // so the crisp embedded JPEG stays painted on screen while actual RAW demosaics offscreen!).
    let cancelThumb: (() => void) | null = null;
    const thumbTimer =
      activeVariant === "preview"
        ? window.setTimeout(() => {
            if (stale || closingRef.current) return;
            const thumbUrl = getAssetMediaUrl(current, "thumb");
            const thumbReq = loadAndDecodeImage(thumbUrl);
            cancelThumb = thumbReq.cancel;
            thumbReq.promise
              .then(() => {
                if (!stale && !closingRef.current) {
                  setDisplayed((prev) =>
                    prev && prev.assetId === current.id && prev.isHighRes
                      ? prev
                      : { assetId: current.id, src: thumbUrl, isHighRes: false, variant: "thumb" }
                  );
                }
              })
              .catch(() => {});
          }, 90)
        : null;

    req.promise
      .then((img) => {
        if (thumbTimer !== null) window.clearTimeout(thumbTimer);
        if (cancelThumb) cancelThumb();
        cacheDecodedPreview(cacheKey, img);
        if (!stale && !closingRef.current) {
          setDisplayed({ assetId: current.id, src: targetUrl, isHighRes: true, variant: activeVariant });
        }
      })
      .catch(() => {
        if (!stale && !closingRef.current) {
          if (activeVariant === "actual_raw") {
            // If actual RAW decode failed, revert cleanly to embedded preview
            setActualRawMode(false);
          } else {
            const thumbUrl = getAssetMediaUrl(current, "thumb");
            setDisplayed({ assetId: current.id, src: thumbUrl, isHighRes: false, variant: "thumb" });
          }
        }
      });

    return () => {
      stale = true;
      if (thumbTimer !== null) window.clearTimeout(thumbTimer);
      req.cancel();
      if (cancelThumb) cancelThumb();
    };
  }, [current, activeVariant]);

  // Gentle, cancelable sequential look-ahead preloader: ONLY starts AFTER current high-res photo finishes,
  // pre-decoding index+1 then index-1 embedded previews into decodedPreviewCache so arrow-key stepping is 0ms & zero-blackout!
  useEffect(() => {
    cancelPreload();
    if (!current || !isCurrentHighResReady || closingRef.current) return;

    const queue = [assets[index + 1], assets[index - 1]].filter(
      (a): a is Asset =>
        Boolean(a && a.mediaType !== "video" && !decodedPreviewCache.has(previewCacheKey(a.id, "preview")))
    );
    if (queue.length === 0) return;

    let cancelled = false;
    const loadNext = (pos: number) => {
      if (cancelled || closingRef.current || pos >= queue.length) return;
      const target = queue[pos];
      const req = loadAndDecodeImage(getAssetMediaUrl(target, "preview"));
      cancelPreloadRef.current = req.cancel;
      req.promise
        .then((img) => {
          cacheDecodedPreview(previewCacheKey(target.id, "preview"), img);
          if (!cancelled) loadNext(pos + 1);
        })
        .catch(() => {
          if (!cancelled) loadNext(pos + 1);
        });
    };

    const timer = window.setTimeout(() => loadNext(0), 50);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      cancelPreload();
    };
  }, [assets, index, current, isCurrentHighResReady, cancelPreload]);

  // Slideshow timer (F20)
  useEffect(() => {
    if (!slideshowPlaying) return;
    const timer = window.setInterval(() => {
      setViewerContextMenu(null);
      setIndex((prev) => (prev + 1) % assets.length);
      setActualRawMode(false);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }, 3500);
    return () => window.clearInterval(timer);
  }, [slideshowPlaying, assets.length]);

  const step = useCallback(
    (delta: number) => {
      cancelPreload();
      setViewerContextMenu(null);
      setIndex((prev) => Math.max(0, Math.min(assets.length - 1, prev + delta)));
      setActualRawMode(false);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    },
    [assets.length, cancelPreload]
  );

  const applyCull = useCallback(
    (patch: Partial<Asset>) => {
      if (!current) return;
      onUpdateAsset(current.id, patch);
      if (autoAdvanceCulling && index < assets.length - 1) {
        step(1);
      }
    },
    [current, onUpdateAsset, autoAdvanceCulling, index, assets.length, step]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!current) return;
      if (e.key === "Escape" && viewerContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setViewerContextMenu(null);
        return;
      }
      if (e.key === "Escape" || e.key === "F11" || e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        handleClose();
      } else if (e.key === "ArrowRight") step(1);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === " ") {
        e.preventDefault();
        if (current.mediaType === "video" && videoRef.current) {
          if (videoRef.current.paused) videoRef.current.play().catch(() => {});
          else videoRef.current.pause();
        } else {
          setSlideshowPlaying((p) => !p);
        }
      } else if (
        e.key.toLowerCase() === "a" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        current.mediaType === "raw"
      ) {
        e.preventDefault();
        setActualRawMode((m) => !m);
      } else if (e.key.toLowerCase() === "h") {
        onUpdateAsset(current.id, { isFavorite: !current.isFavorite });
      } else if (e.key.toLowerCase() === "p") {
        applyCull({ flag: current.flag === "pick" ? "none" : "pick" });
      } else if (e.key.toLowerCase() === "x") {
        applyCull({ flag: current.flag === "reject" ? "none" : "reject" });
      } else if (e.key.toLowerCase() === "u") {
        applyCull({ flag: "none" });
      } else if (["0", "1", "2", "3", "4", "5"].includes(e.key)) {
        applyCull({ rating: Number(e.key) });
      } else if (["6", "7", "8", "9"].includes(e.key)) {
        const match = COLOR_LABELS.find((c) => c.key === e.key);
        if (match) {
          applyCull({ colorLabel: current.colorLabel === match.id ? "" : match.id });
        }
      } else if (e.key.toLowerCase() === "r") {
        onSaveEdit(current.id, { ...edit, rotateDeg: (edit.rotateDeg + (e.shiftKey ? 270 : 90)) % 360 });
      } else if (e.key === "\\") {
        setShowBefore((b) => !b);
      } else if (e.key === "Delete") {
        onRequestDelete([current.id]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, edit, viewerContextMenu, step, handleClose, onUpdateAsset, applyCull, onSaveEdit, onRequestDelete]);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
    };
  }, []);

  if (!current) return null;
  const isVideo = current.mediaType === "video";

  // Detect FastStone screen edges for auto-revealing floating HUDs
  const handleContainerMouseMove = (e: React.MouseEvent) => {
    setCursorHidden(false);
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);

    if (viewerContextMenu) {
      return;
    }

    const w = window.innerWidth;
    const h = window.innerHeight;
    if (e.clientY <= 52) setHudZone("top");
    else if (!isVideo && e.clientY >= h - 92) setHudZone("bottom");
    else if (e.clientX <= 64) setHudZone("left");
    else if (e.clientX >= w - 64 && !showEditDrawer) setHudZone("right");
    else {
      setHudZone("none");
      // Never auto-hide cursor while hovering over native bottom video controls
      if (!(isVideo && e.clientY >= h - 100)) {
        idleTimerRef.current = window.setTimeout(() => {
          setCursorHidden(true);
        }, 1800);
      }
    }

    if (loupeActive) {
      setLoupePos({
        x: (e.clientX / w) * 100,
        y: (e.clientY / h) * 100,
      });
    }
  };

  // Configurable & trackpad-debounced mouse-wheel navigation + zoom-pan awareness
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (viewerContextMenu) setViewerContextMenu(null);
    if (e.ctrlKey || scrollWheelMode === "zoom") {
      setZoom((z) => Math.max(1, Math.min(8, +(z - Math.sign(e.deltaY) * 0.25).toFixed(2))));
      return;
    }
    if (zoom > 1) {
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      return;
    }
    const now = Date.now();
    if (now - lastWheelRef.current < 180) return;
    lastWheelRef.current = now;
    if (e.deltaY > 12) step(1);
    else if (e.deltaY < -12) step(-1);
  };

  const cssFilter = showBefore
    ? "none"
    : `brightness(${1 + edit.exposure * 0.4 + edit.shadows * 0.14 + edit.highlights * 0.1 + (edit.autoTone ? 0.06 : 0)}) contrast(${
        1 + edit.contrast * 0.4 + (edit.autoTone ? 0.1 : 0)
      }) saturate(${edit.autoTone ? 1.12 : 1}) sepia(${edit.temperature > 0 ? (edit.temperature * 0.25).toFixed(2) : 0}) hue-rotate(${
        edit.temperature < 0 ? Math.round(edit.temperature * 16) : 0
      }deg)`;

  const cropClipPath =
    !showBefore &&
    edit.cropX != null &&
    edit.cropY != null &&
    edit.cropW != null &&
    edit.cropH != null
      ? `inset(${(edit.cropY * 100).toFixed(2)}% ${((1 - edit.cropX - edit.cropW) * 100).toFixed(2)}% ${(
          (1 - edit.cropY - edit.cropH) *
          100
        ).toFixed(2)}% ${(edit.cropX * 100).toFixed(2)}%)`
      : undefined;

  const applyCropPreset = (targetRatio: number | null) => {
    if (!targetRatio) {
      onSaveEdit(current.id, {
        ...edit,
        cropX: undefined,
        cropY: undefined,
        cropW: undefined,
        cropH: undefined,
      });
      return;
    }
    const swapped = Math.abs(edit.rotateDeg % 180) === 90;
    const iw = swapped ? current.height || 2 : current.width || 3;
    const ih = swapped ? current.width || 3 : current.height || 2;
    const curRatio = iw / Math.max(1, ih);
    let cropW = 1;
    let cropH = 1;
    if (curRatio > targetRatio) {
      cropW = targetRatio / curRatio;
    } else {
      cropH = curRatio / targetRatio;
    }
    const cropX = (1 - cropW) / 2;
    const cropY = (1 - cropH) / 2;
    onSaveEdit(current.id, { ...edit, cropX, cropY, cropW, cropH });
  };

  const cssTransform = showBefore
    ? `scale(${zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px)`
    : `scale(${loupeActive ? 2.5 : zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px) rotate(${
        edit.rotateDeg + edit.straightenDeg
      }deg) scaleX(${edit.flipH ? -1 : 1}) scaleY(${edit.flipV ? -1 : 1})`;

  const showTopHud = hudZone === "top" || showEditDrawer;
  const showBottomHud = !isVideo && hudZone === "bottom";

  return (
    <div
      className={`fixed inset-0 z-[100] bg-black text-zinc-100 overflow-hidden select-none ${
        cursorHidden && hudZone === "none" && !showEditDrawer && !viewerContextMenu ? "cursor-none" : ""
      }`}
      onMouseMove={handleContainerMouseMove}
      onWheel={handleWheel}
      onClick={() => {
        if (viewerContextMenu) setViewerContextMenu(null);
      }}
    >
      {/* PURE EDGE-TO-EDGE FULL-SCREEN IMAGE CANVAS (100vw x 100vh, ZERO CHROME) */}
      <div
        className="w-screen h-screen flex items-center justify-center overflow-hidden"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
          setLoupeActive(false);
          setCursorHidden(false);
          if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
          const menuW = 224;
          const menuH = isVideo ? 230 : 380;
          const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
          const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
          setViewerContextMenu({ x, y });
        }}
        onDoubleClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (viewerContextMenu) {
            setViewerContextMenu(null);
            return;
          }
          if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
          setLoupeActive(false);
          handleClose();
        }}
        onMouseDown={(e) => {
          if (viewerContextMenu) {
            if (e.button === 0) setViewerContextMenu(null);
            return;
          }
          if (current.mediaType === "video" || e.button !== 0) return;
          const x = (e.clientX / window.innerWidth) * 100;
          const y = (e.clientY / window.innerHeight) * 100;
          // Short 180ms hold triggers 1:1 Loupe without interfering with double-click-to-exit
          holdTimerRef.current = window.setTimeout(() => {
            setLoupePos({ x, y });
            setLoupeActive(true);
          }, 180);
        }}
        onMouseUp={() => {
          if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
          setLoupeActive(false);
        }}
        onMouseLeave={() => {
          if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
          setLoupeActive(false);
        }}
      >
        {current.mediaType === "video" ? (
          <video
            key={`video-${current.id}`}
            ref={videoRef}
            src={getAssetMediaUrl(current, "original")}
            poster={getAssetMediaUrl(current, "thumb")}
            controls
            autoPlay
            playsInline
            preload="auto"
            onDoubleClick={(e) => {
              e.stopPropagation();
              handleClose();
            }}
            onLoadedMetadata={(e) => {
              const dur = e.currentTarget.duration;
              if ((!current.durationMs || current.durationMs <= 0) && Number.isFinite(dur) && dur > 0) {
                onUpdateAsset(current.id, { durationMs: Math.round(dur * 1000) });
              }
            }}
            className="w-screen h-screen object-contain bg-black"
          />
        ) : (
          <div className="relative w-screen h-screen flex items-center justify-center">
            {/* Single persistent double-buffered <img> with decoding="sync" on pre-decoded URLs:
                swaps directly from Image A -> Image B in ONE atomic frame with ZERO black flash or flicker! */}
            {displayed && (
              <img
                src={displayed.src}
                alt={current.fileName}
                draggable={false}
                decoding="sync"
                style={{
                  filter: cssFilter,
                  transform: cssTransform,
                  clipPath: cropClipPath,
                  transformOrigin: loupeActive ? `${loupePos.x}% ${loupePos.y}%` : "center center",
                  transition: loupeActive ? "none" : "transform 160ms ease-out",
                }}
                className="w-screen h-screen object-contain"
              />
            )}
            {current.mediaType === "raw" && (!isCurrentVariantReady || actualRawMode) && (
              <div className="pointer-events-none fixed bottom-4 right-4 z-20 px-2.5 py-1 rounded-full bg-black/70 border border-white/15 text-[11px] text-zinc-200 backdrop-blur-sm">
                {actualRawMode
                  ? isCurrentVariantReady
                    ? "Actual RAW (A)"
                    : "Decoding actual RAW..."
                  : "Loading preview..."}
              </div>
            )}
          </div>
        )}

        {/* Rule of Thirds Grid Overlay (only if toggled on) */}
        {showGrid && (
          <div className="pointer-events-none fixed inset-0 grid grid-cols-3 grid-rows-3">
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="border border-white/15" />
            ))}
          </div>
        )}
      </div>

      {/* EDGE-REVEAL LEFT / RIGHT NAVIGATION ARROWS (Invisible unless cursor touches screen edge) */}
      {hudZone === "left" && index > 0 && (
        <button
          onClick={() => step(-1)}
          className="fixed left-3 top-1/2 -translate-y-1/2 z-30 p-3 rounded-full bg-black/70 hover:bg-black/90 border border-white/15 transition"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}
      {hudZone === "right" && index < assets.length - 1 && (
        <button
          onClick={() => step(1)}
          className="fixed right-3 top-1/2 -translate-y-1/2 z-30 p-3 rounded-full bg-black/70 hover:bg-black/90 border border-white/15 transition"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      )}

      {/* FASTSTONE-STYLE FLOATING TOP HUD (Reveals only when cursor moves to top edge) */}
      <div
        onMouseEnter={() => setHudZone("top")}
        className={`fixed top-0 inset-x-0 z-30 h-12 px-4 flex items-center justify-between bg-gradient-to-b from-black/90 via-black/75 to-transparent backdrop-blur-sm transition-all duration-150 ${
          showTopHud ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-full pointer-events-none"
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-semibold truncate">{current.fileName}</span>
          <span className="text-xs text-zinc-400">
            {index + 1} / {assets.length}
          </span>
          {current.mediaType === "raw" && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
              {actualRawMode ? "RAW · Actual" : "RAW"}
            </span>
          )}
          {backingUpIdSet?.has(current.id) ? (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/25 text-blue-200 border border-blue-400/40 flex items-center gap-1 animate-pulse">
              <CloudUpload className="w-3 h-3" /> Backing up...
            </span>
          ) : current.backupStatus === "cloud" ? (
            <span
              title={
                current.backupProvider
                  ? `Online backup complete (${backupProviderLabel(current.backupProvider)})`
                  : "Online backup complete"
              }
              className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-400/35 flex items-center gap-1"
            >
              <CloudBackedUpIcon className="w-3 h-3" /> Backed Up
            </span>
          ) : null}
          <span className="text-[11px] text-zinc-400 hidden sm:inline">
            {current.width} × {current.height} · {formatBytes(current.fileSizeBytes)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {current.mediaType === "raw" && (
            <button
              onClick={() => setActualRawMode((m) => !m)}
              title={
                actualRawMode
                  ? "Showing decoded actual RAW — press A to switch back to instant embedded JPEG"
                  : "Showing instant embedded JPEG — press A to decode actual RAW sensor data"
              }
              className={`px-2.5 py-1 rounded-lg text-xs transition ${
                actualRawMode
                  ? "bg-amber-500/25 text-amber-200 border border-amber-400/40"
                  : "hover:bg-white/10 text-zinc-200"
              }`}
            >
              Actual RAW (A)
            </button>
          )}
          <button
            onClick={() => setSlideshowPlaying((p) => !p)}
            title="Slideshow (Space)"
            className={`px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 ${
              slideshowPlaying ? "bg-blue-600 text-white" : "hover:bg-white/10 text-zinc-200"
            }`}
          >
            {slideshowPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            Slideshow
          </button>
          <button
            onClick={() => setShowGrid((g) => !g)}
            title="Rule of Thirds Grid"
            className={`p-1.5 rounded-lg ${showGrid ? "bg-blue-600 text-white" : "hover:bg-white/10 text-zinc-200"}`}
          >
            <Grid3X3 className="w-4 h-4" />
          </button>
          <button
            onClick={() => setShowEditDrawer((d) => !d)}
            title="Quick Edits"
            className={`px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 ${
              showEditDrawer ? "bg-blue-600 text-white" : "hover:bg-white/10 text-zinc-200"
            }`}
          >
            <Sliders className="w-3.5 h-3.5" /> Edit
          </button>
          <button
            onClick={() => onReveal(current.id)}
            title="Reveal in Explorer"
            className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-200"
          >
            <FolderOpen className="w-4 h-4" />
          </button>
          <button
            onClick={() => onRequestDelete([current.id])}
            title="Move to Trash"
            className="p-1.5 rounded-lg hover:bg-rose-600/30 text-rose-400"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button onClick={handleClose} title="Exit Fullscreen (Esc / Double-click)" className="p-1.5 rounded-lg hover:bg-white/15 ml-1">
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* FLOATING RIGHT QUICK-EDIT DRAWER (Only when explicitly opened) */}
      {showEditDrawer && (
        <div className="fixed top-12 right-0 bottom-0 z-30 w-72 border-l border-zinc-800 bg-zinc-950/95 backdrop-blur p-4 overflow-y-auto space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">Quick Edits</h3>
            <button onClick={() => onSaveEdit(current.id, DEFAULT_EDIT)} className="text-[11px] text-blue-400 hover:underline">
              Reset
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => onSaveEdit(current.id, { ...edit, rotateDeg: (edit.rotateDeg + 90) % 360 })}
              className="px-2 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs flex items-center justify-center gap-1.5"
            >
              <RotateCw className="w-3.5 h-3.5" /> Rotate 90°
            </button>
            <button
              onClick={() => onSaveEdit(current.id, { ...edit, autoTone: !edit.autoTone })}
              className={`px-2 py-2 rounded-lg border text-xs flex items-center justify-center gap-1.5 ${
                edit.autoTone ? "bg-blue-600/20 border-blue-500 text-blue-300" : "bg-zinc-900 hover:bg-zinc-800 border-zinc-800"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" /> Auto-Tone
            </button>
            <button
              onClick={() => onSaveEdit(current.id, { ...edit, flipH: !edit.flipH })}
              className={`px-2 py-2 rounded-lg border text-xs flex items-center justify-center gap-1.5 ${
                edit.flipH ? "bg-blue-600/20 border-blue-500 text-blue-300" : "bg-zinc-900 hover:bg-zinc-800 border-zinc-800"
              }`}
            >
              <FlipHorizontal className="w-3.5 h-3.5" /> Flip H
            </button>
            <button
              onClick={() => onSaveEdit(current.id, { ...edit, flipV: !edit.flipV })}
              className={`px-2 py-2 rounded-lg border text-xs flex items-center justify-center gap-1.5 ${
                edit.flipV ? "bg-blue-600/20 border-blue-500 text-blue-300" : "bg-zinc-900 hover:bg-zinc-800 border-zinc-800"
              }`}
            >
              <FlipVertical className="w-3.5 h-3.5" /> Flip V
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-1 text-xs text-zinc-400">
              <Crop className="w-3.5 h-3.5" /> Crop Aspect
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              {[
                { label: "Original", ratio: null },
                { label: "1:1", ratio: 1 },
                { label: "4:3", ratio: 4 / 3 },
                { label: "3:2", ratio: 3 / 2 },
                { label: "16:9", ratio: 16 / 9 },
                { label: "4:5", ratio: 4 / 5 },
              ].map((p) => {
                const isOrig = p.ratio === null && edit.cropW == null;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => applyCropPreset(p.ratio)}
                    className={`py-1 rounded-md border transition ${
                      isOrig
                        ? "bg-blue-600/20 border-blue-500 text-blue-300"
                        : "bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          {[
            { label: "Straighten (°)", key: "straightenDeg" as const, min: -15, max: 15, step: 0.5 },
            { label: "Exposure", key: "exposure" as const, min: -1, max: 1, step: 0.05 },
            { label: "Contrast", key: "contrast" as const, min: -1, max: 1, step: 0.05 },
            { label: "Highlights", key: "highlights" as const, min: -1, max: 1, step: 0.05 },
            { label: "Shadows", key: "shadows" as const, min: -1, max: 1, step: 0.05 },
            { label: "Warmth", key: "temperature" as const, min: -1, max: 1, step: 0.05 },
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
        </div>
      )}

      {/* FASTSTONE-STYLE FLOATING BOTTOM FILMSTRIP & CULLING HUD (Hidden completely during video playback so native video controls stay clickable) */}
      {!isVideo && (
      <div
        onMouseEnter={() => setHudZone("bottom")}
        className={`fixed bottom-0 inset-x-0 z-30 bg-gradient-to-t from-black/95 via-black/80 to-transparent backdrop-blur-sm px-4 py-2.5 flex flex-col gap-2 transition-all duration-150 ${
          showBottomHud ? "opacity-100 translate-y-0" : "opacity-0 translate-y-full pointer-events-none"
        }`}
      >
        <div className="flex items-center justify-between text-xs">
          <div className="flex items-center gap-3">
            <button
              onClick={() => onUpdateAsset(current.id, { isFavorite: !current.isFavorite })}
              className={`flex items-center gap-1 px-2 py-1 rounded ${
                current.isFavorite ? "text-rose-400 bg-rose-500/15" : "text-zinc-300 hover:text-white"
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${current.isFavorite ? "fill-current" : ""}`} /> Favorite (H)
            </button>
            <div className="flex items-center gap-0.5">
              {[1, 2, 3, 4, 5].map((st) => (
                <button
                  key={st}
                  onClick={() => applyCull({ rating: current.rating === st ? 0 : st })}
                  className="p-0.5"
                >
                  <Star className={`w-3.5 h-3.5 ${st <= current.rating ? "text-amber-400 fill-amber-400" : "text-zinc-600"}`} />
                </button>
              ))}
            </div>
            <button
              onClick={() => applyCull({ flag: current.flag === "pick" ? "none" : "pick" })}
              className={`px-2 py-0.5 rounded flex items-center gap-1 ${
                current.flag === "pick" ? "bg-emerald-500/20 text-emerald-300" : "text-zinc-300 hover:text-white"
              }`}
            >
              <Flag className="w-3 h-3" /> Pick (P)
            </button>
            <button
              onClick={() => applyCull({ flag: current.flag === "reject" ? "none" : "reject" })}
              className={`px-2 py-0.5 rounded flex items-center gap-1 ${
                current.flag === "reject" ? "bg-rose-500/25 text-rose-300" : "text-zinc-300 hover:text-white"
              }`}
            >
              <X className="w-3 h-3" /> Reject (X)
            </button>
            <div className="flex items-center gap-1.5 border-l border-zinc-700 pl-3">
              {COLOR_LABELS.map((c) => {
                const active = current.colorLabel === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    title={`${c.label} (${c.key})`}
                    onClick={() => applyCull({ colorLabel: active ? "" : (c.id as ColorLabel) })}
                    className={`w-3.5 h-3.5 rounded-full transition ${c.dotClass} ${
                      active ? "ring-2 ring-white scale-110" : "opacity-50 hover:opacity-100"
                    }`}
                  />
                );
              })}
            </div>
            <div className="flex items-center gap-1 border-l border-zinc-700 pl-3">
              {(["hi", "mid", "low"] as QualityTier[]).map((tier) => (
                <button
                  key={tier}
                  onClick={() => applyCull({ qualityTier: tier, qualitySource: "user" })}
                  className={`px-1.5 py-0.5 rounded uppercase text-[10px] font-bold ${
                    current.qualityTier === tier ? "bg-blue-600 text-white" : "bg-zinc-900 text-zinc-400"
                  }`}
                >
                  {tier}
                </button>
              ))}
            </div>
            {onToggleAutoAdvance && (
              <button
                type="button"
                onClick={onToggleAutoAdvance}
                title="Automatically advance to the next photo after rating or flagging"
                className={`px-2 py-0.5 rounded flex items-center gap-1 border text-[11px] ${
                  autoAdvanceCulling
                    ? "bg-blue-600/25 border-blue-500/60 text-blue-300"
                    : "border-zinc-700 text-zinc-400 hover:text-white"
                }`}
              >
                <SkipForward className="w-3 h-3" /> Auto-Next
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 text-zinc-300">
            <button onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(1)))} className="p-1 hover:text-white">
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              title="Reset zoom to 100%"
              className="w-11 text-center hover:text-white"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button onClick={() => setZoom((z) => Math.min(8, +(z + 0.5).toFixed(1)))} className="p-1 hover:text-white">
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {(() => {
            const winStart = Math.max(0, index - 30);
            const winEnd = Math.min(assets.length, index + 31);
            return assets.slice(winStart, winEnd).map((a, offset) => {
              const idx = winStart + offset;
              return (
                <button
                  key={a.id}
                  onClick={() => {
                    setIndex(idx);
                    setActualRawMode(false);
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className={`h-11 w-15 shrink-0 rounded overflow-hidden border-2 transition ${
                    idx === index ? "border-blue-500 scale-105" : "border-transparent opacity-60 hover:opacity-100"
                  }`}
                >
                  <img src={getAssetMediaUrl(a, "thumb")} alt={a.fileName} decoding="async" className="w-full h-full object-cover" />
                </button>
              );
            });
          })()}
        </div>
      </div>
      )}
      {/* FULL-SCREEN RIGHT-CLICK CONTEXT MENU */}
      {viewerContextMenu && (
        <div
          style={{ left: `${viewerContextMenu.x}px`, top: `${viewerContextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[120] w-56 rounded-xl bg-zinc-950/95 backdrop-blur-md border border-white/15 shadow-2xl py-1.5 text-xs text-zinc-100 select-none"
        >
          <div
            className="px-3 py-1 text-[10px] text-zinc-400 truncate border-b border-white/10 mb-1"
            title={current.fileName}
          >
            {current.fileName}
          </div>
          <OpenWithMenuItem
            programs={externalPrograms}
            menuX={viewerContextMenu.x}
            menuWidth={224}
            darkFullscreen
            onOpenWithProgram={(program) => {
              const id = current.id;
              setViewerContextMenu(null);
              onOpenWithProgram([id], program);
            }}
            onChooseProgram={() => {
              const id = current.id;
              setViewerContextMenu(null);
              onChooseExternalProgram([id]);
            }}
            onRemoveProgram={onRemoveExternalProgram}
          />
          <button
            type="button"
            onClick={() => {
              const id = current.id;
              setViewerContextMenu(null);
              onReveal(id);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
          >
            <FolderOpen className="w-3.5 h-3.5 text-amber-400" /> Reveal in Explorer
          </button>
          {onBackupAsset && (
            <button
              type="button"
              onClick={() => {
                const id = current.id;
                setViewerContextMenu(null);
                onBackupAsset(id);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2 font-medium"
            >
              <CloudUpload className="w-3.5 h-3.5 text-emerald-400" />
              {presetBackupProvider
                ? `Backup to ${backupProviderLabel(presetBackupProvider)}`
                : "Backup..."}
            </button>
          )}

          {!isVideo && (
            <>
              <div className="my-1 border-t border-white/10" />
              {current.mediaType === "raw" && (
                <button
                  type="button"
                  onClick={() => {
                    setViewerContextMenu(null);
                    setActualRawMode((m) => !m);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                  {actualRawMode ? "Switch to Embedded Preview (A)" : "Decode Actual RAW (A)"}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setViewerContextMenu(null);
                  onSaveEdit(current.id, { ...edit, rotateDeg: (edit.rotateDeg + 90) % 360 });
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
              >
                <RotateCw className="w-3.5 h-3.5 text-zinc-300" /> Rotate 90° Right (R)
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewerContextMenu(null);
                  setShowEditDrawer((d) => !d);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
              >
                <Sliders className="w-3.5 h-3.5 text-blue-400" /> Quick Edits
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewerContextMenu(null);
                  onUpdateAsset(current.id, { isFavorite: !current.isFavorite });
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
              >
                <Heart className={`w-3.5 h-3.5 ${current.isFavorite ? "text-rose-400 fill-current" : "text-zinc-300"}`} />
                {current.isFavorite ? "Remove Favorite (H)" : "Favorite (H)"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewerContextMenu(null);
                  onUpdateAsset(current.id, { flag: current.flag === "pick" ? "none" : "pick" });
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
              >
                <Flag className={`w-3.5 h-3.5 ${current.flag === "pick" ? "text-emerald-400" : "text-zinc-300"}`} />
                {current.flag === "pick" ? "Unpick (P)" : "Pick (P)"}
              </button>
            </>
          )}

          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            onClick={() => {
              const id = current.id;
              setViewerContextMenu(null);
              onRequestDelete([id]);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-rose-600/25 text-rose-300 flex items-center gap-2"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete...
          </button>
          <button
            type="button"
            onClick={() => {
              setViewerContextMenu(null);
              handleClose();
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 text-zinc-300 flex items-center gap-2"
          >
            <X className="w-3.5 h-3.5" /> Exit Fullscreen (Esc)
          </button>
        </div>
      )}
    </div>
  );
};
