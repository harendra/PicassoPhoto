import React, { useState } from "react";
import {
  X,
  HardDriveDownload,
  MapPin,
  SlidersHorizontal,
  ShieldAlert,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Database,
  RotateCcw,
  Columns2,
  Settings,
  HardDrive,
  Clock,
  Heart,
  Flag,
  Star,
  ClipboardCopy,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Film,
  Camera,
} from "lucide-react";
import {
  Asset,
  DetectedCameraCard,
  ExportResizeRequest,
  ImportDestinationCheck,
  ImportProgressEvent,
  ImportRequest,
  ImportSourcePreview,
  LibraryFolder,
  ScrollWheelMode,
  SetDataDirResult,
  StorageConfigInfo,
} from "../types";
import {
  desktopApi,
  formatBytes,
  formatEta,
  getAssetMediaUrl,
  isTauriRuntime,
  pickNativeFolder,
  pickNativeMediaFile,
} from "../lib/api";
import { normalizePath, pathCompareKey } from "../lib/folderTree";
import { OsmLocationPicker } from "./MapView";

/* ================= F1 + F16: CAMERA IMPORT WIZARD WITH CARD AUTO-DETECT & LIVE PREVIEW ================= */
export const ImportModal: React.FC<{
  initialDestDir?: string;
  libraryFolders?: LibraryFolder[];
  existingAlbumNames?: string[];
  onRememberDestDir?: (dir: string) => void;
  onClose: () => void;
  onRunImport: (req: ImportRequest) => void;
}> = ({
  initialDestDir = "",
  libraryFolders = [],
  existingAlbumNames = [],
  onRememberDestDir,
  onClose,
  onRunImport,
}) => {
  const [detectedCards, setDetectedCards] = useState<DetectedCameraCard[]>([]);
  const [sourceDrive, setSourceDrive] = useState("");
  const [targetRootPath, setTargetRootPath] = useState(initialDestDir);
  const [folderStructure, setFolderStructure] = useState<"YYYY/MM/DD" | "album/YYYYMMDD" | "album/YYYY/MM/DD">(
    "album/YYYY/MM/DD"
  );
  const [albumName, setAlbumName] = useState("");
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [addToLibrary, setAddToLibrary] = useState(true);
  const [assignFallbackGeo, setAssignFallbackGeo] = useState(false);
  const [fallbackLat, setFallbackLat] = useState<number | undefined>(undefined);
  const [fallbackLon, setFallbackLon] = useState<number | undefined>(undefined);
  const [fallbackPlaceName, setFallbackPlaceName] = useState<string>("");

  const [sourcePreview, setSourcePreview] = useState<ImportSourcePreview | null>(null);
  const [isScanningSource, setIsScanningSource] = useState(false);
  const [sourcePreviewError, setSourcePreviewError] = useState<string | null>(null);
  const [destCheck, setDestCheck] = useState<ImportDestinationCheck | null>(null);

  // Explicit user confirmation states
  const [confirmUncheckAddToLib, setConfirmUncheckAddToLib] = useState(false);
  const [confirmExistingAlbum, setConfirmExistingAlbum] = useState(false);

  const previewSeqRef = React.useRef(0);
  const destCheckSeqRef = React.useRef(0);

  // 1. Auto-detect mounted camera cards on open (user can override anytime via Browse or input)
  React.useEffect(() => {
    let cancelled = false;
    desktopApi
      .detectCameraCards()
      .then((cards) => {
        if (cancelled) return;
        setDetectedCards(cards);
        if (cards.length > 0) {
          setSourceDrive((cur) => (cur.trim() ? cur : cards[0].path));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // 2. Automatically scan selected source for photo/video counts & rough size
  React.useEffect(() => {
    const trimmed = sourceDrive.trim();
    if (!trimmed) {
      setSourcePreview(null);
      setSourcePreviewError(null);
      setIsScanningSource(false);
      return;
    }
    const seq = ++previewSeqRef.current;
    setIsScanningSource(true);
    setSourcePreviewError(null);
    const trimmedDest = targetRootPath.trim();
    const trimmedAlbum = folderStructure !== "YYYY/MM/DD" ? albumName.trim() : "";
    const timer = window.setTimeout(() => {
      desktopApi
        .previewImportSource(
          trimmed,
          skipDuplicates,
          trimmedDest || undefined,
          folderStructure,
          trimmedAlbum || undefined
        )
        .then((res) => {
          if (previewSeqRef.current !== seq) return;
          setSourcePreview(res);
          setIsScanningSource(false);
        })
        .catch((err) => {
          if (previewSeqRef.current !== seq) return;
          setSourcePreview(null);
          setSourcePreviewError(String(err));
          setIsScanningSource(false);
        });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [sourceDrive, skipDuplicates, targetRootPath, folderStructure, albumName]);

  // 3. Check if destination is in library & whether AlbumName already exists
  React.useEffect(() => {
    const trimmedDest = targetRootPath.trim();
    const trimmedAlbum = folderStructure !== "YYYY/MM/DD" ? albumName.trim() : "";
    if (!trimmedDest) {
      setDestCheck(null);
      return;
    }
    const seq = ++destCheckSeqRef.current;
    const timer = window.setTimeout(() => {
      if (isTauriRuntime()) {
        desktopApi
          .checkImportDestination(trimmedDest, trimmedAlbum || undefined)
          .then((res) => {
            if (destCheckSeqRef.current !== seq || !res) return;
            const matchesExistingAlbumList =
              Boolean(trimmedAlbum) &&
              existingAlbumNames.some((n) => n.trim().toLowerCase() === trimmedAlbum.toLowerCase());
            setDestCheck({
              ...res,
              albumExists: res.albumExists || matchesExistingAlbumList,
            });
          })
          .catch(() => {});
      } else {
        const destKey = pathCompareKey(normalizePath(trimmedDest));
        const covering = libraryFolders.find((f) => {
          const fk = pathCompareKey(normalizePath(f.rootPath));
          return destKey === fk || (f.isRecursive && destKey.startsWith(`${fk}/`));
        });
        const albumExists =
          Boolean(trimmedAlbum) &&
          existingAlbumNames.some((n) => n.trim().toLowerCase() === trimmedAlbum.toLowerCase());
        setDestCheck({
          isInLibrary: Boolean(covering),
          coveringFolderName: covering?.name || null,
          albumExists,
          existingAlbumPath: albumExists ? `${trimmedDest}/${trimmedAlbum}` : null,
        });
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [targetRootPath, albumName, folderStructure, libraryFolders, existingAlbumNames]);

  // Whenever user switches to a different non-library destination folder, keep "Add to photo library" checked by default
  const prevDestRef = React.useRef(targetRootPath);
  React.useEffect(() => {
    if (targetRootPath !== prevDestRef.current) {
      prevDestRef.current = targetRootPath;
      setAddToLibrary(true);
      setConfirmUncheckAddToLib(false);
    }
  }, [targetRootPath]);

  const dispatchImport = () => {
    const dest = targetRootPath.trim();
    onRememberDestDir?.(dest);
    onRunImport({
      sourceDrive: sourceDrive.trim(),
      targetRootPath: dest,
      folderStructure,
      albumName: folderStructure !== "YYYY/MM/DD" ? albumName.trim() || undefined : undefined,
      mediaTypes: ["raw", "jpeg", "video"],
      skipDuplicates,
      addToLibrary: destCheck?.isInLibrary ? true : addToLibrary,
      fallbackLat: assignFallbackGeo ? fallbackLat : undefined,
      fallbackLon: assignFallbackGeo ? fallbackLon : undefined,
      fallbackPlaceName: assignFallbackGeo ? fallbackPlaceName : undefined,
    });
  };

  const handleStartClick = () => {
    if (!sourceDrive.trim() || !targetRootPath.trim()) return;
    if (folderStructure !== "YYYY/MM/DD" && albumName.trim() && destCheck?.albumExists) {
      setConfirmExistingAlbum(true);
      return;
    }
    dispatchImport();
  };

  const isSelectedCard = detectedCards.some((c) => c.path === sourceDrive);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm" title="Copy from Camera Card">
            <HardDriveDownload className="w-4 h-4 text-blue-400" />
            Camera Import
            <span className="text-[11px] font-normal text-[var(--text-muted)]">· Copy from Camera Card</span>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Mounted Camera Card Detection Banner */}
          {detectedCards.length > 0 && (
            <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 text-emerald-300 font-medium">
                <Camera className="w-4 h-4 shrink-0" />
                <span>
                  {detectedCards.length === 1
                    ? `Camera card detected: ${detectedCards[0].path}`
                    : `${detectedCards.length} camera cards detected`}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {detectedCards.map((card) => (
                  <button
                    key={card.path}
                    type="button"
                    onClick={() => setSourceDrive(card.path)}
                    className={`px-2 py-0.5 rounded-md border text-[10px] font-mono transition ${
                      sourceDrive === card.path
                        ? "bg-emerald-600/30 border-emerald-400 text-emerald-200 font-semibold"
                        : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-white"
                    }`}
                  >
                    {card.path}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[var(--text-secondary)] font-medium">Source Camera Card / Folder</label>
                {isSelectedCard && (
                  <span className="text-[10px] text-emerald-400 font-medium">Auto-selected</span>
                )}
              </div>
              <div className="flex gap-1.5">
                <input
                  value={sourceDrive}
                  onChange={(e) => setSourceDrive(e.target.value)}
                  placeholder="Select camera card or folder..."
                  className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const p = await pickNativeFolder("Select Source Camera Card / Folder");
                    if (p) setSourceDrive(p);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
                >
                  Browse
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Destination Folder</label>
              <div className="flex gap-1.5">
                <input
                  value={targetRootPath}
                  onChange={(e) => setTargetRootPath(e.target.value)}
                  placeholder="Select destination folder..."
                  className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const p = await pickNativeFolder("Select Destination Folder");
                    if (p) {
                      setTargetRootPath(p);
                      onRememberDestDir?.(p);
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
                >
                  Browse
                </button>
              </div>
            </div>
          </div>

          {/* Automatic Source Summary (Photos, Videos & Rough Size) */}
          {sourceDrive.trim() && (
            <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px]">
              {isScanningSource ? (
                <div className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <RefreshCw className="w-3.5 h-3.5 text-blue-400 animate-spin shrink-0" />
                  <span>Scanning source for photos, videos, and estimated size...</span>
                </div>
              ) : sourcePreviewError ? (
                <div className="text-rose-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{sourcePreviewError}</span>
                </div>
              ) : sourcePreview ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-blue-400" />
                      {sourcePreview.newPhotos.toLocaleString()} photo{sourcePreview.newPhotos === 1 ? "" : "s"}
                      {(sourcePreview.rawCount > 0 || sourcePreview.jpegCount > 0) && (
                        <span className="font-normal text-[var(--text-muted)]">
                          ({sourcePreview.rawCount} RAW, {sourcePreview.jpegCount} JPEG)
                        </span>
                      )}
                    </span>
                    <span className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                      <Film className="w-3.5 h-3.5 text-teal-400" />
                      {sourcePreview.newVideos.toLocaleString()} video{sourcePreview.newVideos === 1 ? "" : "s"}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-blue-600/20 text-blue-300 font-semibold">
                      ~{formatBytes(sourcePreview.newBytes)} to import
                    </span>
                    {sourcePreview.newBytes > 0 && (
                      <span
                        className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-medium flex items-center gap-1"
                        title="Rough estimate assuming ~100 MB/s UHS-II / USB 3.0 card reader; live ETA updates automatically from actual card speed once copying starts"
                      >
                        <Clock className="w-3 h-3" /> Est. ~{formatEta(Math.max(1, sourcePreview.newBytes / (100 * 1024 * 1024)))}
                      </span>
                    )}
                  </div>
                  {sourcePreview.duplicateCount > 0 && (
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {sourcePreview.duplicateCount.toLocaleString()} already copied / in library skipped (
                      {formatBytes(sourcePreview.duplicateBytes)})
                    </span>
                  )}
                </div>
              ) : (
                <div className="text-[var(--text-muted)]">
                  Ready to inspect photos and videos from <span className="font-mono">{sourceDrive.trim()}</span>.
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Folder Organization</label>
              <select
                value={folderStructure}
                onChange={(e) => setFolderStructure(e.target.value as typeof folderStructure)}
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
              >
                <option value="YYYY/MM/DD">YYYY/MM/DD</option>
                <option value="album/YYYYMMDD">&lt;AlbumName&gt;/YYYYMMDD</option>
                <option value="album/YYYY/MM/DD">&lt;AlbumName&gt;/YYYY/MM/DD</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Album Name (Optional)</label>
              <input
                value={albumName}
                onChange={(e) => {
                  setAlbumName(e.target.value);
                  setConfirmExistingAlbum(false);
                }}
                disabled={folderStructure === "YYYY/MM/DD"}
                placeholder="e.g. SummerTrip"
                className={`w-full bg-[var(--bg-elevated)] border rounded-lg px-2.5 py-1.5 outline-none disabled:opacity-50 ${
                  folderStructure !== "YYYY/MM/DD" && albumName.trim() && destCheck?.albumExists
                    ? "border-amber-500/70"
                    : "border-[var(--border-subtle)]"
                }`}
              />
              {folderStructure !== "YYYY/MM/DD" && albumName.trim() && destCheck?.albumExists && (
                <div className="text-[10px] text-amber-300 flex items-center gap-1 pt-0.5">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  Album &ldquo;{albumName.trim()}&rdquo; already exists in destination.
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={skipDuplicates}
                onChange={(e) => setSkipDuplicates(e.target.checked)}
                className="accent-blue-500"
              />
              <span>Skip duplicates already in library</span>
            </label>

            {/* Destination Library Membership & Add to Photo Library Option */}
            {targetRootPath.trim() && destCheck && (
              destCheck.isInLibrary ? (
                <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 text-[11px] flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    Destination is already in your photo library
                    {destCheck.coveringFolderName ? ` (${destCheck.coveringFolderName})` : ""} — copied files will be
                    indexed automatically.
                  </span>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={addToLibrary}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setAddToLibrary(true);
                          setConfirmUncheckAddToLib(false);
                        } else {
                          // Ask user if they want to add to the photo library before unchecking
                          setConfirmUncheckAddToLib(true);
                        }
                      }}
                      className="accent-blue-500"
                    />
                    <span>
                      Add destination folder to photo library{" "}
                      <span className="text-[var(--text-muted)]">(recommended — folder is not in library yet)</span>
                    </span>
                  </label>

                  {confirmUncheckAddToLib && (
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-100 space-y-2 text-[11px]">
                      <div className="font-semibold flex items-center gap-1.5 text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Add destination folder to photo library?
                      </div>
                      <p className="text-[var(--text-secondary)]">
                        <span className="font-mono text-[var(--text-primary)]">{targetRootPath.trim()}</span> is not
                        currently in your photo library. Do you want to add it so imported photos &amp; videos appear
                        in PicassoPhoto, or just copy the files?
                      </p>
                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setAddToLibrary(true);
                            setConfirmUncheckAddToLib(false);
                          }}
                          className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold"
                        >
                          Yes, Add to Library
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAddToLibrary(false);
                            setConfirmUncheckAddToLib(false);
                          }}
                          className="px-3 py-1 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium"
                        >
                          No, Just Copy Files
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            )}
          </div>

          {/* Optional Default Location when GPS is Missing */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)]/60 border border-[var(--border-subtle)] space-y-2.5">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="font-semibold flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-blue-400" />
                Set Default Location for Photos Without GPS
              </span>
              <input
                type="checkbox"
                checked={assignFallbackGeo}
                onChange={(e) => setAssignFallbackGeo(e.target.checked)}
                className="accent-blue-500"
              />
            </label>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Photos that already have a location keep their original GPS coordinates. Photos without one will use
              this location.
            </p>
            {assignFallbackGeo && (
              <OsmLocationPicker
                lat={fallbackLat}
                lon={fallbackLon}
                placeName={fallbackPlaceName}
                onChange={(lat, lon, place) => {
                  setFallbackLat(lat);
                  setFallbackLon(lon);
                  setFallbackPlaceName(place);
                }}
              />
            )}
          </div>

          {/* Same AlbumName Explicit Confirmation */}
          {confirmExistingAlbum && (
            <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/40 space-y-2 text-[11px]">
              <div className="font-semibold text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Album &ldquo;{albumName.trim()}&rdquo; already exists — are you sure?
              </div>
              <p className="text-[var(--text-secondary)]">
                New photos and videos will be copied into the existing{" "}
                <span className="font-mono text-[var(--text-primary)]">
                  {destCheck?.existingAlbumPath || albumName.trim()}
                </span>{" "}
                album folder (existing files will not be overwritten).
              </p>
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setConfirmExistingAlbum(false)}
                  className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium"
                >
                  Change Album Name
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmExistingAlbum(false);
                    dispatchImport();
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold"
                >
                  Yes, I&apos;m Sure — Start Copy
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--text-muted)]">
            Copies in background so you can keep browsing.
          </span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs">
              Cancel
            </button>
            <button
              disabled={!sourceDrive.trim() || !targetRootPath.trim() || confirmUncheckAddToLib}
              onClick={handleStartClick}
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold"
            >
              {sourcePreview && sourcePreview.newFiles > 0
                ? `Start Copy (${sourcePreview.newFiles.toLocaleString()} files)`
                : "Start Copy"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ================= LIVE BACKGROUND COPY STATUS VIEW ("Copy in progress" SIDEBAR MENU) ================= */
export const CopyInProgressView: React.FC<{
  status: ImportProgressEvent;
  onCancelCopy: (jobId: string) => void;
  onOpenDestination: (destDir: string) => void;
  onDismiss: () => void;
}> = ({ status, onCancelCopy, onOpenDestination, onDismiss }) => {
  const isIndexingPhase = status.phase === "indexing" && !status.done;
  const pct =
    status.totalBytes > 0
      ? Math.min(100, Math.round((status.copiedBytes / status.totalBytes) * 100))
      : status.totalFiles > 0
      ? Math.min(100, Math.round((status.processedFiles / status.totalFiles) * 100))
      : status.done
      ? 100
      : 0;
  const speedLabel =
    status.bytesPerSec > 0 ? `${(status.bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s` : "Measuring...";

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Header Card */}
        <div className="p-5 rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  status.cancelled
                    ? "bg-amber-500/20 text-amber-400"
                    : status.done
                    ? "bg-emerald-500/20 text-emerald-400"
                    : isIndexingPhase
                    ? "bg-indigo-500/20 text-indigo-300"
                    : "bg-blue-500/20 text-blue-400"
                }`}
              >
                {status.cancelled ? (
                  <XCircle className="w-5 h-5" />
                ) : status.done ? (
                  <CheckCircle2 className="w-5 h-5" />
                ) : (
                  <RefreshCw className="w-5 h-5 animate-spin" />
                )}
              </div>
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  {status.cancelled
                    ? "Camera Import Cancelled"
                    : status.done
                    ? "Camera Import Complete"
                    : isIndexingPhase
                    ? "Card Copy Complete — Indexing on Destination Drive"
                    : "Camera Import - Copy in Progress"}
                </h2>
                {status.done ? (
                  <p className="text-xs text-[var(--text-secondary)]">
                    Finished processing {status.processedFiles.toLocaleString()} of {status.totalFiles.toLocaleString()}{" "}
                    files in {formatEta(status.elapsedSeconds)} ({speedLabel} avg).
                  </p>
                ) : isIndexingPhase ? (
                  <p className="text-xs text-[var(--text-secondary)]">
                    All files are copied — you can safely eject your camera card while thumbnails &amp; EXIF index on
                    your drive.
                  </p>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenDestination(status.targetRootPath)}
                className="px-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs font-medium flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5 text-amber-400" /> Open Destination
              </button>
              {!status.done && !isIndexingPhase ? (
                <button
                  type="button"
                  onClick={() => onCancelCopy(status.jobId)}
                  className="px-3 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 text-rose-300 text-xs font-semibold"
                >
                  Cancel Copy
                </button>
              ) : status.done ? (
                <button
                  type="button"
                  onClick={onDismiss}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                >
                  Dismiss
                </button>
              ) : null}
            </div>
          </div>

          {/* Safe-to-eject banner during post-copy SSD indexing */}
          {isIndexingPhase && (
            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                <strong>Safe to eject camera card.</strong> Raw copy completed at {speedLabel}; indexing photos in the
                background on your destination drive now.
              </span>
            </div>
          )}

          {/* Byte-Accurate Progress Bar + Live ETA & Speed */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <span>{pct}% complete</span>
                {!status.done && !isIndexingPhase && (
                  <span className="px-2 py-0.5 rounded bg-blue-600/20 text-blue-300 font-mono text-[11px]">
                    Est. {formatEta(status.etaSeconds)} left · {speedLabel}
                  </span>
                )}
              </span>
              <span className="font-mono text-[var(--text-secondary)]">
                {status.processedFiles.toLocaleString()} / {status.totalFiles.toLocaleString()} files ·{" "}
                {formatBytes(status.copiedBytes)} / {formatBytes(status.totalBytes)}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
              <div
                className={`h-full transition-all duration-150 ${
                  status.cancelled
                    ? "bg-amber-500"
                    : status.done
                    ? "bg-emerald-500"
                    : isIndexingPhase
                    ? "bg-indigo-500 animate-pulse"
                    : "bg-gradient-to-r from-blue-500 to-indigo-400"
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>

          {/* Active File Details */}
          {!status.done && (
            <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                  {isIndexingPhase ? "Post-Copy Indexing" : "Currently Copying"}
                </span>
                {status.currentMediaType && (
                  <span className="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 font-mono text-[10px] uppercase">
                    {status.currentMediaType}
                  </span>
                )}
              </div>
              <div className="font-semibold text-[var(--text-primary)] truncate">
                {status.currentFile || "Preparing..."}
              </div>
              {status.currentDestPath && (
                <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                  → {status.currentDestPath}
                </div>
              )}
            </div>
          )}

          {/* Metric Breakdown Grid (includes Estimated Time Remaining & Transfer Speed) */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Est. Time Left</div>
              <div className="text-base font-bold text-indigo-300 mt-0.5">
                {status.done ? "Done" : isIndexingPhase ? "Indexing" : formatEta(status.etaSeconds)}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Speed</div>
              <div className="text-base font-bold text-cyan-300 mt-0.5">{speedLabel}</div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Copied</div>
              <div className="text-base font-bold text-emerald-400 mt-0.5">{status.copiedCount.toLocaleString()}</div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Remaining</div>
              <div className="text-base font-bold text-blue-400 mt-0.5">{status.remainingFiles.toLocaleString()}</div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Skipped / Errors</div>
              <div className="text-base font-bold text-[var(--text-secondary)] mt-0.5">
                {status.skippedDuplicates.toLocaleString()}
                {status.errorCount > 0 && (
                  <span className="text-rose-400 ml-1">/ {status.errorCount} err</span>
                )}
              </div>
            </div>
          </div>

          {/* Source & Destination Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px] pt-1">
            <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)]/60 border border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)] uppercase">Source</div>
              <div className="font-mono text-[var(--text-primary)] truncate mt-0.5">{status.sourceDrive}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)]/60 border border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)] uppercase">
                Destination {status.addToLibrary ? "· Added to Library" : "· Copy Only (Not in Library)"}
              </div>
              <div className="font-mono text-[var(--text-primary)] truncate mt-0.5">
                {status.targetRootPath}
                {status.albumName ? ` / ${status.albumName}` : ""}
              </div>
            </div>
          </div>
        </div>

        {/* Recently Copied Files */}
        {status.recentFiles.length > 0 && (
          <div className="p-4 rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              Recently Copied Files ({status.recentFiles.length} latest)
            </div>
            <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border-subtle)] text-[11px] font-mono">
              {status.recentFiles.map((fname, i) => (
                <div key={`${fname}-${i}`} className="py-1.5 flex items-center gap-2 text-[var(--text-primary)]">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">{fname}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Errors (if any) */}
        {status.errors.length > 0 && (
          <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 space-y-2">
            <div className="text-xs font-semibold text-rose-300">
              Errors ({status.errors.length})
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1 text-[11px] font-mono text-rose-200">
              {status.errors.map((err, i) => (
                <div key={i} className="break-all">
                  {err}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface SavedExportPreset {
  id: string;
  label: string;
  mode: "edge" | "box" | "percent";
  maxLongestEdge: number;
  maxWidth: number;
  maxHeight: number;
  scalePercent: number;
  resamplingMethod: "lanczos3" | "catmull_rom" | "mitchell" | "area";
  format: "jpeg" | "webp" | "png" | "tiff";
  quality: number;
  targetMaxKb: string;
  filenameSuffix: string;
  watermarkText: string;
  outputSharpening: boolean;
}

const BUILTIN_EXPORT_PRESETS: SavedExportPreset[] = [
  {
    id: "web-2048",
    label: "Web 2048px",
    mode: "edge",
    maxLongestEdge: 2048,
    maxWidth: 2048,
    maxHeight: 2048,
    scalePercent: 50,
    resamplingMethod: "lanczos3",
    format: "jpeg",
    quality: 92,
    targetMaxKb: "",
    filenameSuffix: "_2048px",
    watermarkText: "",
    outputSharpening: true,
  },
  {
    id: "social-1600",
    label: "Social 1600px (<2 MB)",
    mode: "edge",
    maxLongestEdge: 1600,
    maxWidth: 1600,
    maxHeight: 1600,
    scalePercent: 50,
    resamplingMethod: "lanczos3",
    format: "jpeg",
    quality: 88,
    targetMaxKb: "2000",
    filenameSuffix: "_social",
    watermarkText: "",
    outputSharpening: true,
  },
  {
    id: "4k-3840",
    label: "4K Print 3840px",
    mode: "edge",
    maxLongestEdge: 3840,
    maxWidth: 3840,
    maxHeight: 2160,
    scalePercent: 100,
    resamplingMethod: "lanczos3",
    format: "jpeg",
    quality: 96,
    targetMaxKb: "",
    filenameSuffix: "_4k",
    watermarkText: "",
    outputSharpening: true,
  },
  {
    id: "half-50",
    label: "50% Scale",
    mode: "percent",
    maxLongestEdge: 2048,
    maxWidth: 2048,
    maxHeight: 2048,
    scalePercent: 50,
    resamplingMethod: "lanczos3",
    format: "jpeg",
    quality: 92,
    targetMaxKb: "",
    filenameSuffix: "_50pct",
    watermarkText: "",
    outputSharpening: true,
  },
];

function computeDefaultExportDir(assets: Asset[]): string {
  try {
    const saved = window.localStorage.getItem("picasso:lastExportDir");
    if (saved) return saved;
  } catch {
    // Ignore storage error
  }
  const fp = assets[0]?.filePath || "";
  if (fp) {
    const isWin = fp.includes("\\");
    const sep = isWin ? "\\" : "/";
    const idx = Math.max(fp.lastIndexOf("\\"), fp.lastIndexOf("/"));
    if (idx > 0) {
      return `${fp.slice(0, idx)}${sep}Resized`;
    }
  }
  return "D:\\Exports\\Resized";
}

function loadCustomExportPresets(): SavedExportPreset[] {
  try {
    const raw = window.localStorage.getItem("picasso:exportPresets");
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/* ================= F7: RESIZE, EXPORT PRESETS & QUICK SHARE MODAL ================= */
export const ExportResizeModal: React.FC<{
  assets: Asset[];
  onClose: () => void;
  onExecute: (req: ExportResizeRequest) => void;
  onCopyClipboard: (asset: Asset) => void;
}> = ({ assets, onClose, onExecute, onCopyClipboard }) => {
  const [customPresets, setCustomPresets] = useState<SavedExportPreset[]>(loadCustomExportPresets);
  const [destinationDir, setDestinationDir] = useState(() => computeDefaultExportDir(assets));
  const [newSubfolderName, setNewSubfolderName] = useState("");
  const [resizeMode, setResizeMode] = useState<"edge" | "box" | "percent">("edge");
  const [maxLongestEdge, setMaxLongestEdge] = useState(2048);
  const [maxWidth, setMaxWidth] = useState(1920);
  const [maxHeight, setMaxHeight] = useState(1080);
  const [scalePercent, setScalePercent] = useState(50);
  const [resamplingMethod, setResamplingMethod] = useState<"lanczos3" | "catmull_rom" | "mitchell" | "area">("lanczos3");
  const [format, setFormat] = useState<"jpeg" | "webp" | "png" | "tiff">("jpeg");
  const [quality, setQuality] = useState(92);
  const [targetMaxKb, setTargetMaxKb] = useState<string>("");
  const [watermarkText, setWatermarkText] = useState("");
  const [watermarkPosition, setWatermarkPosition] = useState<"bottom_right" | "bottom_left" | "top_right" | "center">(
    "bottom_right"
  );
  const [watermarkOpacity, setWatermarkOpacity] = useState(45);
  const [filenameSuffix, setFilenameSuffix] = useState("_resized");
  const [conflictPolicy, setConflictPolicy] = useState<"rename" | "skip" | "overwrite">("rename");
  const [preventUpscale, setPreventUpscale] = useState(true);
  const [outputSharpening, setOutputSharpening] = useState(true);
  const [preserveExif, setPreserveExif] = useState(true);
  const [stripGpsOnly, setStripGpsOnly] = useState(false);
  const [suppressDuplicateAlerts, setSuppressDuplicateAlerts] = useState(true);

  const applyPreset = (p: SavedExportPreset) => {
    setResizeMode(p.mode);
    setMaxLongestEdge(p.maxLongestEdge);
    setMaxWidth(p.maxWidth);
    setMaxHeight(p.maxHeight);
    setScalePercent(p.scalePercent);
    setResamplingMethod(p.resamplingMethod);
    setFormat(p.format);
    setQuality(p.quality);
    setTargetMaxKb(p.targetMaxKb);
    setFilenameSuffix(p.filenameSuffix);
    setWatermarkText(p.watermarkText);
    setOutputSharpening(p.outputSharpening);
  };

  const handleSavePreset = () => {
    const name = window.prompt("Name for this reusable export preset:", `Custom ${maxLongestEdge}px`);
    if (!name || !name.trim()) return;
    const next: SavedExportPreset = {
      id: `custom-${Date.now()}`,
      label: name.trim(),
      mode: resizeMode,
      maxLongestEdge,
      maxWidth,
      maxHeight,
      scalePercent,
      resamplingMethod,
      format,
      quality,
      targetMaxKb,
      filenameSuffix,
      watermarkText,
      outputSharpening,
    };
    const updated = [...customPresets, next];
    setCustomPresets(updated);
    try {
      window.localStorage.setItem("picasso:exportPresets", JSON.stringify(updated));
    } catch {
      // Ignore storage error
    }
  };

  const imageCount = assets.filter((a) => a.mediaType !== "video").length;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <SlidersHorizontal className="w-4 h-4 text-blue-400" />
            Resize & Export ({imageCount} photo{imageCount === 1 ? "" : "s"})
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Reusable Presets (Built-in + User Saved) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Export Presets
              </span>
              <button
                type="button"
                onClick={handleSavePreset}
                className="text-[11px] text-blue-400 hover:underline"
              >
                + Save Current as Preset
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[...BUILTIN_EXPORT_PRESETS, ...customPresets].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="px-2.5 py-1 rounded-full bg-[var(--bg-elevated)] hover:bg-blue-600/20 border border-[var(--border-subtle)] text-[11px]"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Destination Folder & Optional On-the-Fly Subfolder */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="md:col-span-2 space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Destination Folder</label>
              <div className="flex gap-1.5">
                <input
                  value={destinationDir}
                  onChange={(e) => setDestinationDir(e.target.value)}
                  className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const p = await pickNativeFolder("Select Export Destination Folder");
                    if (p) setDestinationDir(p);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
                >
                  Browse
                </button>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">New Subfolder (Optional)</label>
              <input
                value={newSubfolderName}
                onChange={(e) => setNewSubfolderName(e.target.value)}
                placeholder="e.g. Web_Export"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {/* Dimensions & Resampling */}
          <div className="p-3 rounded-xl bg-[var(--bg-elevated)]/55 border border-[var(--border-subtle)] space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[var(--text-secondary)] font-medium">Resize Mode</label>
                <select
                  value={resizeMode}
                  onChange={(e) => setResizeMode(e.target.value as typeof resizeMode)}
                  className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                >
                  <option value="edge">Longest Edge (px)</option>
                  <option value="box">Fit Within Width × Height (px)</option>
                  <option value="percent">Scale by Percentage (%)</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[var(--text-secondary)] font-medium">Resize Filter</label>
                <select
                  value={resamplingMethod}
                  onChange={(e) => setResamplingMethod(e.target.value as typeof resamplingMethod)}
                  className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                >
                  <option value="lanczos3">Lanczos-3 (Sharpest · Default)</option>
                  <option value="catmull_rom">Bicubic</option>
                  <option value="mitchell">Smooth</option>
                  <option value="area">Fast (Box)</option>
                </select>
              </div>
            </div>

            {resizeMode === "edge" ? (
              <div className="grid grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Longest Edge (px)</label>
                  <input
                    type="number"
                    min={64}
                    max={20000}
                    value={maxLongestEdge}
                    onChange={(e) => setMaxLongestEdge(Number(e.target.value))}
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Format</label>
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as typeof format)}
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="jpeg">JPEG</option>
                    <option value="webp">WebP</option>
                    <option value="png">PNG (Lossless)</option>
                    <option value="tiff">TIFF (Lossless)</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Quality ({quality}%)</label>
                  <input
                    type="range"
                    min={50}
                    max={100}
                    value={quality}
                    disabled={format === "png" || format === "tiff"}
                    onChange={(e) => setQuality(Number(e.target.value))}
                    className="w-full accent-blue-500 mt-2 disabled:opacity-40"
                  />
                </div>
              </div>
            ) : resizeMode === "box" ? (
              <div className="grid grid-cols-4 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Max Width (px)</label>
                  <input
                    type="number"
                    min={64}
                    value={maxWidth}
                    onChange={(e) => setMaxWidth(Number(e.target.value))}
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Max Height (px)</label>
                  <input
                    type="number"
                    min={64}
                    value={maxHeight}
                    onChange={(e) => setMaxHeight(Number(e.target.value))}
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Format</label>
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as typeof format)}
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="jpeg">JPEG</option>
                    <option value="webp">WebP</option>
                    <option value="png">PNG</option>
                    <option value="tiff">TIFF</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Quality ({quality}%)</label>
                  <input
                    type="range"
                    min={50}
                    max={100}
                    value={quality}
                    disabled={format === "png" || format === "tiff"}
                    onChange={(e) => setQuality(Number(e.target.value))}
                    className="w-full accent-blue-500 mt-2 disabled:opacity-40"
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Scale (%)</label>
                  <input
                    type="number"
                    min={5}
                    max={200}
                    value={scalePercent}
                    onChange={(e) => setScalePercent(Number(e.target.value))}
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Format</label>
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as typeof format)}
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="jpeg">JPEG</option>
                    <option value="webp">WebP</option>
                    <option value="png">PNG (Lossless)</option>
                    <option value="tiff">TIFF (Lossless)</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Quality ({quality}%)</label>
                  <input
                    type="range"
                    min={50}
                    max={100}
                    value={quality}
                    disabled={format === "png" || format === "tiff"}
                    onChange={(e) => setQuality(Number(e.target.value))}
                    className="w-full accent-blue-500 mt-2 disabled:opacity-40"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Target File Size, Suffix, Conflict Policy */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Target Max Size (KB, JPEG)</label>
              <input
                type="number"
                min={50}
                value={targetMaxKb}
                onChange={(e) => setTargetMaxKb(e.target.value)}
                placeholder="Optional, e.g. 2000"
                disabled={format !== "jpeg"}
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none disabled:opacity-40"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Filename Suffix</label>
              <input
                value={filenameSuffix}
                onChange={(e) => setFilenameSuffix(e.target.value)}
                placeholder="e.g. _2048px"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">If File Exists</label>
              <select
                value={conflictPolicy}
                onChange={(e) => setConflictPolicy(e.target.value as typeof conflictPolicy)}
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
              >
                <option value="rename">Auto-Rename (_1, _2)</option>
                <option value="skip">Skip Existing</option>
                <option value="overwrite">Overwrite</option>
              </select>
            </div>
          </div>

          {/* Optional Text Watermark */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Watermark Text (Optional)</label>
              <input
                value={watermarkText}
                onChange={(e) => setWatermarkText(e.target.value)}
                placeholder="e.g. © Picasso Photo"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Position</label>
              <select
                value={watermarkPosition}
                disabled={!watermarkText.trim()}
                onChange={(e) => setWatermarkPosition(e.target.value as typeof watermarkPosition)}
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none disabled:opacity-40"
              >
                <option value="bottom_right">Bottom Right</option>
                <option value="bottom_left">Bottom Left</option>
                <option value="top_right">Top Right</option>
                <option value="center">Center</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Opacity ({watermarkOpacity}%)</label>
              <input
                type="range"
                min={15}
                max={85}
                value={watermarkOpacity}
                disabled={!watermarkText.trim()}
                onChange={(e) => setWatermarkOpacity(Number(e.target.value))}
                className="w-full accent-blue-500 mt-2 disabled:opacity-40"
              />
            </div>
          </div>

          {/* Quality, Metadata & Provenance Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={preventUpscale}
                onChange={(e) => setPreventUpscale(e.target.checked)}
                className="accent-blue-500"
              />
              <span>Do not upscale smaller photos</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={outputSharpening}
                onChange={(e) => setOutputSharpening(e.target.checked)}
                className="accent-blue-500"
              />
              <span>Subtle output sharpening after downscale</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={preserveExif}
                onChange={(e) => setPreserveExif(e.target.checked)}
                className="accent-blue-500"
              />
              <span>Keep photo metadata &amp; color profile (EXIF / ICC)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={stripGpsOnly}
                disabled={!preserveExif}
                onChange={(e) => setStripGpsOnly(e.target.checked)}
                className="accent-blue-500"
              />
              <span className={!preserveExif ? "opacity-50" : ""}>Strip GPS coordinates only (privacy)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer sm:col-span-2">
              <input
                type="checkbox"
                checked={suppressDuplicateAlerts}
                onChange={(e) => setSuppressDuplicateAlerts(e.target.checked)}
                className="accent-blue-500"
              />
              <span>Don&apos;t flag exported copies as duplicates</span>
            </label>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
          {assets[0] ? (
            <button
              type="button"
              onClick={() => onCopyClipboard(assets[0])}
              className="px-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-xs flex items-center gap-1.5"
            >
              <ClipboardCopy className="w-3.5 h-3.5" /> Copy Image to Clipboard
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs">
              Cancel
            </button>
            <button
              disabled={imageCount === 0 || !destinationDir.trim()}
              onClick={() => {
                try {
                  window.localStorage.setItem("picasso:lastExportDir", destinationDir.trim());
                } catch {
                  // Ignore storage error
                }
                onExecute({
                  assetIds: assets.filter((a) => a.mediaType !== "video").map((a) => a.id),
                  destinationDir: destinationDir.trim(),
                  newSubfolderName: newSubfolderName.trim() || undefined,
                  maxLongestEdge: resizeMode === "edge" ? maxLongestEdge : undefined,
                  maxWidth: resizeMode === "box" ? maxWidth : undefined,
                  maxHeight: resizeMode === "box" ? maxHeight : undefined,
                  scalePercent: resizeMode === "percent" ? scalePercent : undefined,
                  resamplingMethod,
                  outputSharpening,
                  format,
                  quality,
                  targetMaxKb: format === "jpeg" && targetMaxKb ? Number(targetMaxKb) : undefined,
                  watermarkText: watermarkText.trim() || undefined,
                  watermarkPosition,
                  watermarkOpacity: watermarkOpacity / 100,
                  filenameSuffix,
                  conflictPolicy,
                  preventUpscale,
                  preserveExif,
                  stripGpsOnly,
                  suppressDuplicateAlerts,
                });
              }}
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold"
            >
              Resize & Export ({imageCount})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ================= F23: MANDATORY EXPLICIT USER APPROVAL DELETION MODAL ================= */
export const DeleteApprovalModal: React.FC<{
  assets: Asset[];
  isPermanentPurge?: boolean;
  onCancel: () => void;
  onApprove: () => void;
}> = ({ assets, isPermanentPurge = false, onCancel, onApprove }) => {
  const totalBytes = assets.reduce((s, a) => s + a.fileSizeBytes, 0);
  const hiCount = assets.filter((a) => a.qualityTier === "hi").length;
  const midCount = assets.filter((a) => a.qualityTier === "mid").length;
  const lowCount = assets.filter((a) => a.qualityTier === "low").length;

  return (
    <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-[var(--bg-panel)] border border-rose-500/40 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 bg-rose-500/10 border-b border-rose-500/20 flex items-center gap-2.5 text-rose-300 font-semibold text-sm">
          <ShieldAlert className="w-5 h-5 shrink-0" />
          {isPermanentPurge ? "Empty Trash Permanently?" : "Move to Trash?"}
        </div>

        <div className="p-5 space-y-4 text-xs">
          <p className="text-[var(--text-primary)] leading-relaxed">
            {isPermanentPurge ? (
              <>
                Permanently delete <strong>{assets.length} item(s)</strong> (
                <strong>{formatBytes(totalBytes)}</strong>)? This cannot be undone.
              </>
            ) : (
              <>
                Move <strong>{assets.length} item(s)</strong> (<strong>{formatBytes(totalBytes)}</strong>) to{" "}
                <strong>Trash</strong>? You can restore them anytime from the Trash view.
              </>
            )}
          </p>

          {(hiCount > 0 || midCount > 0 || lowCount > 0) && (
            <div className="flex gap-2 text-[11px]">
              {hiCount > 0 && <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">Hi: {hiCount}</span>}
              {midCount > 0 && <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">Mid: {midCount}</span>}
              {lowCount > 0 && <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300">Low: {lowCount}</span>}
            </div>
          )}

          {/* Sample Thumbnails */}
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {assets.slice(0, 6).map((a) => (
              <div key={a.id} className="w-16 h-14 shrink-0 rounded overflow-hidden border border-[var(--border-subtle)]">
                <img src={getAssetMediaUrl(a, "thumb")} alt={a.fileName} className="w-full h-full object-cover" />
              </div>
            ))}
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2">
          <button onClick={onCancel} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs font-medium">
            Cancel
          </button>
          <button
            onClick={onApprove}
            className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold"
          >
            {isPermanentPurge ? "Delete Permanently" : `Move to Trash (${assets.length})`}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ================= NON-DESTRUCTIVE REMOVE LIBRARY FOLDER CONFIRMATION MODAL ================= */
export const RemoveFolderModal: React.FC<{
  folder: LibraryFolder;
  isRemoving?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ folder, isRemoving = false, onCancel, onConfirm }) => {
  return (
    <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 bg-rose-500/10 border-b border-rose-500/20 flex items-center justify-between">
          <div className="flex items-center gap-2.5 text-rose-300 font-semibold text-sm">
            <FolderMinus className="w-5 h-5 shrink-0" />
            Remove Folder from Library
          </div>
          <button
            onClick={onCancel}
            disabled={isRemoving}
            className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          <p className="text-[var(--text-primary)] leading-relaxed">
            Remove <strong>"{folder.name}"</strong> ({folder.assetCount.toLocaleString()} indexed item
            {folder.assetCount === 1 ? "" : "s"}) from your PicassoPhoto library?
          </p>

          <div className="px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[11px] text-[var(--text-secondary)] break-all">
            {folder.rootPath}
          </div>

          <div className="px-3 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 leading-relaxed">
            <strong>Your original files on disk will NOT be deleted.</strong> This only removes the folder from your
            Picasso Photo Manager library. You can add it back anytime.
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2">
          <button
            onClick={onCancel}
            disabled={isRemoving}
            className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-40 text-xs font-medium"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={isRemoving}
            className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold"
          >
            {isRemoving ? "Removing..." : "Remove from Library"}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ================= FIRST-RUN ONBOARDING MODAL (LIBRARY FOLDER + INDEX LOCATION + DIRECT OPEN) ================= */
export const FirstRunOnboardingModal: React.FC<{
  storageConfig: StorageConfigInfo | null;
  onComplete: (opts: {
    customDataDir: string | null;
    folderToAdd: string | null;
    fileToOpen: string | null;
  }) => Promise<void>;
}> = ({ storageConfig, onComplete }) => {
  const defaultDir = storageConfig?.activeDataDir || storageConfig?.defaultDataDir || "";
  const [dataDir, setDataDir] = useState(defaultDir);
  const [chosenFolder, setChosenFolder] = useState<string | null>(null);
  const [chosenFile, setChosenFile] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (defaultDir && !dataDir) {
      setDataDir(defaultDir);
    }
  }, [defaultDir, dataDir]);

  const dataDirChanged =
    dataDir.trim().length > 0 && defaultDir.length > 0 && dataDir.trim() !== defaultDir;

  const submit = async (override?: { folder?: string | null; file?: string | null }) => {
    if (isSubmitting) return;
    setError(null);
    setIsSubmitting(true);
    try {
      await onComplete({
        customDataDir: dataDirChanged ? dataDir.trim() : null,
        folderToAdd: override && "folder" in override ? (override.folder ?? null) : chosenFolder,
        fileToOpen: override && "file" in override ? (override.file ?? null) : chosenFile,
      });
    } catch (e) {
      setError(String(e));
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-blue-600/15 via-indigo-600/10 to-transparent border-b border-[var(--border-subtle)] flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center font-bold text-white text-base shadow shrink-0">
            P
          </div>
          <div>
            <h2 className="text-sm font-bold text-[var(--text-primary)]">Welcome to Picasso Photo Manager</h2>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Choose where to store your library data, then add a photo folder or open a photo.
            </p>
          </div>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {/* Step 1: Index & Settings Location */}
          <div className="p-4 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold flex items-center gap-1.5 text-[var(--text-primary)]">
                <Database className="w-4 h-4 text-blue-400" />
                1. Library Index &amp; Settings Folder
              </div>
              {dataDirChanged && (
                <span className="px-2 py-0.5 rounded bg-blue-500/20 text-blue-300 text-[10px] font-medium">
                  Custom Location
                </span>
              )}
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Your library index, cached thumbnails, and settings will be stored here. For large libraries, a fast SSD
              is recommended.
            </p>
            <div className="flex gap-1.5">
              <input
                value={dataDir}
                onChange={(e) => {
                  setDataDir(e.target.value);
                  setError(null);
                }}
                disabled={isSubmitting}
                placeholder="Choose folder for index & settings..."
                className="flex-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={isSubmitting}
                onClick={async () => {
                  const picked = await pickNativeFolder("Choose Folder to Save Library Index & Settings");
                  if (picked) {
                    setDataDir(picked);
                    setError(null);
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium shrink-0 disabled:opacity-50"
              >
                Browse...
              </button>
            </div>
          </div>

          {/* Step 2: Add Folder to Library OR Open a JPEG / RAW Photo Directly */}
          <div className="space-y-2.5">
            <div className="font-semibold text-[var(--text-primary)]">
              2. Add a Photo Folder or Open a Photo Directly
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Option A: Add Library Folder */}
              <div
                className={`p-3.5 rounded-xl border transition space-y-2.5 ${
                  chosenFolder
                    ? "bg-blue-600/10 border-blue-500/60"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)]"
                }`}
              >
                <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                  <FolderPlus className="w-4 h-4 text-blue-400 shrink-0" />
                  Add Folder to Library
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  Index all photos, RAW files &amp; videos inside a folder and keep it synced automatically.
                </p>
                {chosenFolder && (
                  <div className="px-2 py-1.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)] font-mono text-[10px] text-blue-300 break-all">
                    {chosenFolder}
                  </div>
                )}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={async () => {
                    const picked = await pickNativeFolder("Add Photo Library Folder");
                    if (picked) {
                      setChosenFolder(picked);
                      setChosenFile(null);
                      setError(null);
                    }
                  }}
                  className="w-full px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold"
                >
                  {chosenFolder ? "Change Folder..." : "Choose Photo Folder..."}
                </button>
              </div>

              {/* Option B: Open JPEG / RAW Directly */}
              <div
                className={`p-3.5 rounded-xl border transition space-y-2.5 ${
                  chosenFile
                    ? "bg-emerald-600/10 border-emerald-500/60"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)]"
                }`}
              >
                <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                  <ImageIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                  Open a JPEG / RAW File
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  Open an image right away — its parent folder is automatically added to your library if not already indexed.
                </p>
                {chosenFile && (
                  <div className="px-2 py-1.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)] font-mono text-[10px] text-emerald-300 break-all">
                    {chosenFile}
                  </div>
                )}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={async () => {
                    const picked = await pickNativeMediaFile("Open JPEG or RAW Photo");
                    if (picked) {
                      setChosenFile(picked);
                      setChosenFolder(null);
                      setError(null);
                    }
                  }}
                  className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-semibold disabled:opacity-50"
                >
                  {chosenFile ? "Change Photo..." : "Open JPEG / RAW..."}
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px]">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => submit({ folder: null, file: null })}
            className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-xs font-medium disabled:opacity-40"
          >
            Skip for Now
          </button>
          <button
            type="button"
            disabled={isSubmitting || (!chosenFolder && !chosenFile && !dataDirChanged)}
            onClick={() => submit()}
            className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold"
          >
            {isSubmitting
              ? dataDirChanged
                ? "Saving Location & Restarting..."
                : "Starting..."
              : dataDirChanged
              ? "Save Location & Continue"
              : chosenFile
              ? "Open Photo"
              : chosenFolder
              ? "Add Folder & Start Indexing"
              : "Continue"}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ================= F19: SIDE-BY-SIDE COMPARE MODAL ================= */
export const CompareModal: React.FC<{
  assets: Asset[];
  onClose: () => void;
  onUpdateAsset: (id: string, patch: Partial<Asset>) => void;
}> = ({ assets, onClose, onUpdateAsset }) => {
  const [zoom, setZoom] = useState(1);

  return (
    <div className="fixed inset-0 z-50 bg-black/95 flex flex-col text-zinc-100">
      <div className="h-12 px-4 border-b border-zinc-800 flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Columns2 className="w-4 h-4 text-blue-400" />
          Compare Photos ({assets.length})
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span>Zoom: {Math.round(zoom * 100)}%</span>
          <input
            type="range"
            min={1}
            max={3}
            step={0.1}
            value={zoom}
            onChange={(e) => setZoom(parseFloat(e.target.value))}
            className="w-32 accent-blue-500"
          />
          <button onClick={onClose} className="p-1.5 rounded hover:bg-zinc-800">
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div
        className={`flex-1 grid gap-2 p-3 min-h-0 ${
          assets.length <= 2 ? "grid-cols-2" : "grid-cols-2 grid-rows-2"
        }`}
      >
        {assets.slice(0, 4).map((a) => (
          <div key={a.id} className="rounded-xl border border-zinc-800 bg-zinc-950 flex flex-col overflow-hidden">
            <div className="flex-1 overflow-hidden flex items-center justify-center bg-black">
              <img
                src={getAssetMediaUrl(a, "preview")}
                alt={a.fileName}
                style={{ transform: `scale(${zoom})`, transition: "transform 150ms ease-out" }}
                className="max-h-full max-w-full object-contain"
              />
            </div>
            <div className="px-3 py-2 border-t border-zinc-800 flex items-center justify-between text-xs">
              <div className="truncate">
                <span className="font-semibold">{a.fileName}</span>
                <span className="text-zinc-400 ml-2">
                  {[
                    a.qualityTier !== "unrated" ? a.qualityTier.toUpperCase() : null,
                    a.exif?.shutterSpeed || null,
                    a.exif?.iso ? `ISO ${a.exif.iso}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => onUpdateAsset(a.id, { isFavorite: !a.isFavorite })}
                  className={`p-1 rounded ${a.isFavorite ? "text-rose-400" : "text-zinc-500"}`}
                >
                  <Heart className={`w-4 h-4 ${a.isFavorite ? "fill-current" : ""}`} />
                </button>
                <button
                  onClick={() => onUpdateAsset(a.id, { flag: a.flag === "pick" ? "none" : "pick" })}
                  className={`p-1 rounded ${a.flag === "pick" ? "text-emerald-400" : "text-zinc-500"}`}
                >
                  <Flag className="w-4 h-4" />
                </button>
                <button
                  onClick={() => onUpdateAsset(a.id, { rating: a.rating === 5 ? 0 : 5 })}
                  className={`p-1 rounded ${a.rating === 5 ? "text-amber-400" : "text-zinc-500"}`}
                >
                  <Star className={`w-4 h-4 ${a.rating === 5 ? "fill-current" : ""}`} />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

/* ================= SETTINGS & TOOLS MODAL ================= */
export const SettingsToolsModal: React.FC<{
  scrollWheelMode: ScrollWheelMode;
  selectedAssetIds: string[];
  storageConfig: StorageConfigInfo | null;
  cacheLimitGb: number;
  onUpdateCacheLimit: (gb: number) => void;
  onBackupCatalog: () => void;
  onUpdateDataDir: (newDir: string | null, migrateExisting: boolean) => Promise<SetDataDirResult | null>;
  onRestartApp: () => void;
  onChangeScrollMode: (m: ScrollWheelMode) => void;
  onShiftSelectedDates: (offsetHours: number) => void;
  onClose: () => void;
}> = ({
  scrollWheelMode,
  selectedAssetIds,
  storageConfig,
  cacheLimitGb,
  onUpdateCacheLimit,
  onBackupCatalog,
  onUpdateDataDir,
  onRestartApp,
  onChangeScrollMode,
  onShiftSelectedDates,
  onClose,
}) => {
  const [shiftHours, setShiftHours] = useState(0);
  const [targetDataDir, setTargetDataDir] = useState(
    storageConfig?.configuredDataDir || storageConfig?.activeDataDir || ""
  );
  const [migrateExisting, setMigrateExisting] = useState(true);
  const [isApplyingDir, setIsApplyingDir] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);

  React.useEffect(() => {
    if (storageConfig) {
      setTargetDataDir(storageConfig.configuredDataDir || storageConfig.activeDataDir);
    }
  }, [storageConfig?.activeDataDir, storageConfig?.configuredDataDir]);

  const currentConfigured = storageConfig?.configuredDataDir || storageConfig?.activeDataDir || "";
  const hasDirChanges = targetDataDir.trim().length > 0 && targetDataDir.trim() !== currentConfigured;

  const handleSaveDataDir = async () => {
    if (!targetDataDir.trim() || isApplyingDir) return;
    setDirError(null);
    setIsApplyingDir(true);
    try {
      await onUpdateDataDir(targetDataDir.trim(), migrateExisting);
    } catch (e) {
      setDirError(String(e));
    } finally {
      setIsApplyingDir(false);
    }
  };

  const handleResetDataDir = async () => {
    if (isApplyingDir) return;
    setDirError(null);
    setIsApplyingDir(true);
    try {
      const res = await onUpdateDataDir(null, migrateExisting);
      if (res) {
        setTargetDataDir(res.config.configuredDataDir || res.config.defaultDataDir);
      }
    } catch (e) {
      setDirError(String(e));
    } finally {
      setIsApplyingDir(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Settings className="w-4 h-4 text-blue-400" />
            Settings
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {/* Index, Thumbnails & Settings Storage Folder */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-semibold flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-blue-400" />
                  Library Data Folder
                  {storageConfig?.isCustom && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/20 text-blue-300">
                      Custom
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                  Stores your library index, cached thumbnails, settings, preview cache, and Trash.
                </div>
              </div>
              {storageConfig && (
                <button
                  type="button"
                  onClick={() => desktopApi.openFolderInExplorer(storageConfig.activeDataDir)}
                  title="Open Folder in Explorer"
                  className="px-2.5 py-1 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] flex items-center gap-1 shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-amber-400" /> Open Folder
                </button>
              )}
            </div>

            {storageConfig && (
              <div className="flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)]">
                <span className="px-2 py-0.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)]">
                  Library Index: {formatBytes(storageConfig.catalogBytes)}
                </span>
                <span className="px-2 py-0.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)]">
                  Thumbnails: {formatBytes(storageConfig.thumbsBytes)}
                </span>
                <span className="px-2 py-0.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)]">
                  Preview Cache: {formatBytes(storageConfig.cacheBytes)}
                </span>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex gap-1.5">
                <input
                  value={targetDataDir}
                  onChange={(e) => {
                    setTargetDataDir(e.target.value);
                    setDirError(null);
                  }}
                  placeholder="Choose folder..."
                  disabled={isApplyingDir}
                  className="flex-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500 disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={isApplyingDir}
                  onClick={async () => {
                    const picked = await pickNativeFolder("Choose Library Data Folder");
                    if (picked) {
                      setTargetDataDir(picked);
                      setDirError(null);
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium shrink-0 disabled:opacity-50"
                >
                  Browse...
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 cursor-pointer text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={migrateExisting}
                    disabled={isApplyingDir}
                    onChange={(e) => setMigrateExisting(e.target.checked)}
                    className="accent-blue-500"
                  />
                  <span>Copy existing library data to the new folder</span>
                </label>

                <div className="flex items-center gap-1.5 ml-auto">
                  {storageConfig?.isCustom && (
                    <button
                      type="button"
                      disabled={isApplyingDir}
                      onClick={handleResetDataDir}
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] flex items-center gap-1 disabled:opacity-40"
                    >
                      <RotateCcw className="w-3 h-3" /> Reset to Default
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!hasDirChanges || isApplyingDir}
                    onClick={handleSaveDataDir}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold text-[11px]"
                  >
                    {isApplyingDir ? "Moving..." : "Save Location"}
                  </button>
                </div>
              </div>
            </div>

            {dirError && (
              <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px]">
                {dirError}
              </div>
            )}

            {storageConfig?.restartRequired && (
              <div className="px-3 py-2.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-200 flex items-center justify-between gap-3 text-[11px]">
                <div className="min-w-0">
                  <div className="font-semibold">Restart required to switch to the new folder</div>
                  <div className="font-mono text-[10px] text-amber-300/90 truncate">
                    Next launch: {storageConfig.configuredDataDir || storageConfig.defaultDataDir}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onRestartApp}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold shrink-0"
                >
                  Restart Now
                </button>
              </div>
            )}
          </div>

          {/* Cache Size Limit & Library Backup */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-semibold">Cache Size Limit</div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Automatically clears older cached thumbnails and previews when the limit is reached.
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <input
                  type="range"
                  min={2}
                  max={50}
                  value={cacheLimitGb}
                  onChange={(e) => onUpdateCacheLimit(Number(e.target.value))}
                  className="w-32 accent-blue-500"
                />
                <span className="text-xs font-mono w-12 text-right">{cacheLimitGb} GB</span>
              </div>
            </div>

            <div className="pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold">Backup Library</div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Save a backup copy of your library index, ratings, edits, and locations.
                </div>
              </div>
              <button
                type="button"
                onClick={onBackupCatalog}
                className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs font-medium flex items-center gap-1.5 shrink-0"
              >
                <HardDrive className="w-3.5 h-3.5 text-blue-400" /> Backup Library
              </button>
            </div>
          </div>

          {/* Viewer Navigation */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold">Full-Screen Scroll Wheel</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Choose whether scrolling switches photos or zooms in full-screen view.
              </div>
            </div>
            <select
              value={scrollWheelMode}
              onChange={(e) => onChangeScrollMode(e.target.value as ScrollWheelMode)}
              className="bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5"
            >
              <option value="navigate">Navigate Next / Prev</option>
              <option value="zoom">Zoom In / Out</option>
            </select>
          </div>

          {/* Date/Timezone Shifting */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] space-y-2">
            <div className="font-semibold flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-blue-400" /> Shift Photo Dates / Timezone
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                value={shiftHours}
                onChange={(e) => setShiftHours(Number(e.target.value))}
                className="w-24 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5"
              />
              <span className="text-[var(--text-secondary)]">hours offset ({selectedAssetIds.length} selected)</span>
              <button
                disabled={selectedAssetIds.length === 0 || shiftHours === 0}
                onClick={() => onShiftSelectedDates(shiftHours)}
                className="ml-auto px-3 py-1.5 rounded-lg bg-blue-600 disabled:opacity-40 text-white font-medium"
              >
                Apply Shift
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ================= F16: BATCH GEOLOCATION MODAL (OPENSTREETMAP) ================= */
export const BatchLocationModal: React.FC<{
  assets: Asset[];
  onClose: () => void;
  onApply: (payload: {
    assetIds: string[];
    lat: number;
    lon: number;
    placeName: string;
  }) => void;
  onClear: (assetIds: string[]) => void;
}> = ({ assets, onClose, onApply, onClear }) => {
  const firstWithGeo = assets.find((a) => a.locationLat != null && a.locationLon != null);
  const [lat, setLat] = useState<number | undefined>(firstWithGeo?.locationLat);
  const [lon, setLon] = useState<number | undefined>(firstWithGeo?.locationLon);
  const [placeName, setPlaceName] = useState<string>(firstWithGeo?.locationPlaceName || "");
  const [onlyMissingGps, setOnlyMissingGps] = useState(false);

  const missingGpsCount = assets.filter((a) => a.locationLat == null || a.locationLon == null).length;
  const existingGpsCount = assets.length - missingGpsCount;
  const targetAssets = onlyMissingGps
    ? assets.filter((a) => a.locationLat == null || a.locationLon == null)
    : assets;

  const canApply =
    targetAssets.length > 0 &&
    lat != null &&
    lon != null &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <MapPin className="w-4 h-4 text-blue-400" />
            Assign Location ({assets.length.toLocaleString()} photo{assets.length === 1 ? "" : "s"} selected)
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Selected Photos Preview Strip */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex gap-1.5 overflow-x-auto pb-0.5">
              {assets.slice(0, 8).map((a) => (
                <div
                  key={a.id}
                  className="w-12 h-10 shrink-0 rounded overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                >
                  <img
                    src={getAssetMediaUrl(a, "thumb")}
                    alt={a.fileName}
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                </div>
              ))}
              {assets.length > 8 && (
                <div className="w-12 h-10 shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-center text-[10px] font-semibold text-[var(--text-secondary)]">
                  +{(assets.length - 8).toLocaleString()}
                </div>
              )}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] shrink-0 text-right">
              <div>{missingGpsCount.toLocaleString()} without GPS</div>
              <div>{existingGpsCount.toLocaleString()} already geotagged</div>
            </div>
          </div>

          {/* Interactive OpenStreetMap Picker */}
          <OsmLocationPicker
            lat={lat}
            lon={lon}
            placeName={placeName}
            onChange={(nextLat, nextLon, nextPlace) => {
              setLat(nextLat);
              setLon(nextLon);
              const isRawCoords = /^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(nextPlace.trim());
              if (!isRawCoords || !placeName.trim()) {
                setPlaceName(nextPlace);
              }
            }}
          />

          {/* Editable Place Name & Exact Lat/Lon Inputs */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="md:col-span-1 space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Place Name</label>
              <input
                value={placeName}
                onChange={(e) => setPlaceName(e.target.value)}
                placeholder="e.g. Kyoto, Japan"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Latitude (-90 to 90)</label>
              <input
                type="number"
                step="0.0001"
                value={lat ?? ""}
                onChange={(e) => setLat(e.target.value === "" ? undefined : parseFloat(e.target.value))}
                placeholder="35.0116"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Longitude (-180 to 180)</label>
              <input
                type="number"
                step="0.0001"
                value={lon ?? ""}
                onChange={(e) => setLon(e.target.value === "" ? undefined : parseFloat(e.target.value))}
                placeholder="135.7681"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {existingGpsCount > 0 && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyMissingGps}
                onChange={(e) => setOnlyMissingGps(e.target.checked)}
                className="accent-blue-500"
              />
              <span>Only geotag photos missing GPS (preserve existing EXIF/assigned GPS on {existingGpsCount} photo{existingGpsCount === 1 ? "" : "s"})</span>
            </label>
          )}
          <p className="text-[11px] text-[var(--text-muted)]">
            Original image files are never modified, and photos appear on the Map right away.
          </p>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
          {existingGpsCount > 0 ? (
            <button
              type="button"
              onClick={() => onClear(assets.map((a) => a.id))}
              className="px-3 py-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/30 text-rose-300 text-xs font-medium"
            >
              Clear Location ({existingGpsCount})
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs">
              Cancel
            </button>
            <button
              disabled={!canApply}
              onClick={() => {
                if (!canApply || lat == null || lon == null) return;
                onApply({
                  assetIds: targetAssets.map((a) => a.id),
                  lat,
                  lon,
                  placeName: placeName.trim() || `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
                });
              }}
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold"
            >
              Apply Location to {targetAssets.length.toLocaleString()} Photo{targetAssets.length === 1 ? "" : "s"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
