import React, { useState } from "react";
import {
  X,
  HardDriveDownload,
  MapPin,
  SlidersHorizontal,
  ShieldAlert,
  Columns2,
  Settings,
  ExternalLink,
  CloudUpload,
  Sparkles,
  Clock,
  Heart,
  Flag,
  Star,
  ClipboardCopy,
} from "lucide-react";
import {
  AIProviderConfig,
  Asset,
  BackupTarget,
  ExportResizeRequest,
  ExternalProgram,
  ImportRequest,
  ScrollWheelMode,
} from "../types";
import { formatBytes, getAssetMediaUrl, pickNativeFolder } from "../lib/api";
import { OsmLocationPicker } from "./MapView";

/* ================= F1 + F16: IMPORT WIZARD WITH OPENSTREETMAP LOCATION PICKER ================= */
export const ImportModal: React.FC<{
  onClose: () => void;
  onRunImport: (req: ImportRequest) => void;
}> = ({ onClose, onRunImport }) => {
  const [sourceDrive, setSourceDrive] = useState("F:\\DCIM");
  const [targetRootPath, setTargetRootPath] = useState("D:\\Photos");
  const [folderStructure, setFolderStructure] = useState<"YYYY/MM/DD" | "album/YYYYMMDD" | "album/YYYY/MM/DD">(
    "album/YYYY/MM/DD"
  );
  const [albumName, setAlbumName] = useState("WinterTrip");
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [assignFallbackGeo, setAssignFallbackGeo] = useState(true);
  const [fallbackLat, setFallbackLat] = useState<number | undefined>(43.0618);
  const [fallbackLon, setFallbackLon] = useState<number | undefined>(141.3545);
  const [fallbackPlaceName, setFallbackPlaceName] = useState<string>("Sapporo, Hokkaido, Japan");

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <HardDriveDownload className="w-4 h-4 text-blue-400" />
            Import from Camera / SD Card / External Media (F1 + OpenStreetMap Geotagging)
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Source Drive / Folder</label>
              <div className="flex gap-1.5">
                <input
                  value={sourceDrive}
                  onChange={(e) => setSourceDrive(e.target.value)}
                  className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const p = await pickNativeFolder("Select Source Camera / SD Card Folder");
                    if (p) setSourceDrive(p);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
                >
                  Browse
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Target Library Root</label>
              <div className="flex gap-1.5">
                <input
                  value={targetRootPath}
                  onChange={(e) => setTargetRootPath(e.target.value)}
                  className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const p = await pickNativeFolder("Select Target Library Root Folder");
                    if (p) setTargetRootPath(p);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
                >
                  Browse
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Folder Structure (Lazy RAW/JPEG/Video)</label>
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
                onChange={(e) => setAlbumName(e.target.value)}
                disabled={folderStructure === "YYYY/MM/DD"}
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none disabled:opacity-50"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={skipDuplicates}
              onChange={(e) => setSkipDuplicates(e.target.checked)}
              className="accent-blue-500"
            />
            <span>Skip exact SHA-256 duplicates already in library (F9)</span>
          </label>

          {/* Optional OpenStreetMap Location Picker when GPS Geodata is Missing */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)]/60 border border-[var(--border-subtle)] space-y-2.5">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="font-semibold flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-blue-400" />
                Assign Location via OpenStreetMap if GPS Geodata Is Missing
              </span>
              <input
                type="checkbox"
                checked={assignFallbackGeo}
                onChange={(e) => setAssignFallbackGeo(e.target.checked)}
                className="accent-blue-500"
              />
            </label>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Photos that already contain EXIF GPS coordinates keep their exact camera GPS. Photos without geodata
              receive this OpenStreetMap pin non-destructively in the catalog.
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
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2">
          <button onClick={onClose} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs">
            Cancel
          </button>
          <button
            onClick={() =>
              onRunImport({
                sourceDrive,
                targetRootPath,
                folderStructure,
                albumName,
                mediaTypes: ["raw", "jpeg", "video"],
                skipDuplicates,
                fallbackLat: assignFallbackGeo ? fallbackLat : undefined,
                fallbackLon: assignFallbackGeo ? fallbackLon : undefined,
                fallbackPlaceName: assignFallbackGeo ? fallbackPlaceName : undefined,
              })
            }
            className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
          >
            Start Recursive Import
          </button>
        </div>
      </div>
    </div>
  );
};

/* ================= F7: RESIZE, EXPORT PRESETS & QUICK SHARE MODAL ================= */
export const ExportResizeModal: React.FC<{
  assets: Asset[];
  onClose: () => void;
  onExecute: (req: ExportResizeRequest) => void;
  onCopyClipboard: (asset: Asset) => void;
}> = ({ assets, onClose, onExecute, onCopyClipboard }) => {
  const [destinationDir, setDestinationDir] = useState("D:\\Exports\\Web_2048px");
  const [maxLongestEdge, setMaxLongestEdge] = useState(2048);
  const [format, setFormat] = useState<"jpeg" | "webp" | "png">("jpeg");
  const [quality, setQuality] = useState(93);
  const [targetMaxKb, setTargetMaxKb] = useState<string>("");
  const [watermarkText, setWatermarkText] = useState("");
  const [filenameSuffix, setFilenameSuffix] = useState("_2048px");
  const [preserveExif, setPreserveExif] = useState(true);
  const [stripGpsOnly, setStripGpsOnly] = useState(false);
  const [suppressDuplicateAlerts, setSuppressDuplicateAlerts] = useState(true);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <SlidersHorizontal className="w-4 h-4 text-blue-400" />
            Resize & Export ({assets.length} photo{assets.length > 1 ? "s" : ""})
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          {/* Quick Presets */}
          <div className="flex flex-wrap gap-1.5">
            {[
              { label: "Web 2048px", edge: 2048, suffix: "_2048px", q: 93 },
              { label: "Social 1600px (<2MB)", edge: 1600, suffix: "_social", q: 88, kb: "2000" },
              { label: "4K Print 3840px", edge: 3840, suffix: "_4k", q: 96 },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setMaxLongestEdge(p.edge);
                  setFilenameSuffix(p.suffix);
                  setQuality(p.q);
                  setTargetMaxKb(p.kb || "");
                }}
                className="px-2.5 py-1 rounded-full bg-[var(--bg-elevated)] hover:bg-blue-600/20 border border-[var(--border-subtle)] text-[11px]"
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="space-y-1">
            <label className="text-[var(--text-secondary)] font-medium">Destination Folder (Non-Destructive)</label>
            <div className="flex gap-1.5">
              <input
                value={destinationDir}
                onChange={(e) => setDestinationDir(e.target.value)}
                className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
              />
              <button
                type="button"
                onClick={async () => {
                  const p = await pickNativeFolder("Select Export Destination Folder");
                  if (p) setDestinationDir(p);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
              >
                Browse
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Longest Edge (px)</label>
              <input
                type="number"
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
                <option value="jpeg">JPEG (Lanczos-3)</option>
                <option value="webp">WebP</option>
                <option value="png">PNG Lossless</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Quality ({quality}%)</label>
              <input
                type="range"
                min={60}
                max={100}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="w-full accent-blue-500 mt-2"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Target Max Size (KB, optional)</label>
              <input
                value={targetMaxKb}
                onChange={(e) => setTargetMaxKb(e.target.value)}
                placeholder="e.g. 2000"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)]">Optional Watermark Text</label>
              <input
                value={watermarkText}
                onChange={(e) => setWatermarkText(e.target.value)}
                placeholder="© Picasso Photo"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5 pt-1">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={preserveExif} onChange={(e) => setPreserveExif(e.target.checked)} className="accent-blue-500" />
              <span>Preserve full EXIF, IPTC, XMP & ICC color profile (F7)</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={stripGpsOnly} onChange={(e) => setStripGpsOnly(e.target.checked)} className="accent-blue-500" />
              <span>Strip GPS coordinates only for privacy</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={suppressDuplicateAlerts}
                onChange={(e) => setSuppressDuplicateAlerts(e.target.checked)}
                className="accent-blue-500"
              />
              <span>Suppress F9 duplicate alerts if exported into a watched library folder</span>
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
              <ClipboardCopy className="w-3.5 h-3.5" /> Copy to Clipboard
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs">
              Cancel
            </button>
            <button
              onClick={() =>
                onExecute({
                  assetIds: assets.map((a) => a.id),
                  destinationDir,
                  maxLongestEdge,
                  format,
                  quality,
                  targetMaxKb: targetMaxKb ? Number(targetMaxKb) : undefined,
                  watermarkText: watermarkText || undefined,
                  filenameSuffix,
                  preventUpscale: true,
                  preserveExif,
                  stripGpsOnly,
                  suppressDuplicateAlerts,
                })
              }
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
            >
              Export with Lanczos-3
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
          {isPermanentPurge ? "Approve Permanent Trash Purge" : "User Approval Required Before Deletion"}
        </div>

        <div className="p-5 space-y-4 text-xs">
          <p className="text-[var(--text-primary)] leading-relaxed">
            {isPermanentPurge ? (
              <>
                You are about to <strong>permanently delete {assets.length} file(s)</strong> (
                <strong>{formatBytes(totalBytes)}</strong>) from In-App Trash. This cannot be undone.
              </>
            ) : (
              <>
                Confirm moving <strong>{assets.length} file(s)</strong> (<strong>{formatBytes(totalBytes)}</strong>) to{" "}
                <strong>In-App Trash / OS Recycle Bin</strong>? Files on local, USB, and NAS drives remain recoverable
                from the Trash view until permanently emptied.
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
            {isPermanentPurge ? "Approve Permanent Delete" : `Approve Move to Trash (${assets.length})`}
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
          Side-by-Side Comparison ({assets.length} photos · Synchronized Zoom)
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
                  {a.qualityTier.toUpperCase()} · {a.exif?.shutterSpeed || ""} · ISO {a.exif?.iso || "—"}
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

/* ================= SETTINGS & TOOLS MODAL (F10, F11, F12, F22) ================= */
export const SettingsToolsModal: React.FC<{
  scrollWheelMode: ScrollWheelMode;
  externalPrograms: ExternalProgram[];
  backupTargets: BackupTarget[];
  aiProviders: AIProviderConfig[];
  selectedAssetIds: string[];
  onChangeScrollMode: (m: ScrollWheelMode) => void;
  onShiftSelectedDates: (offsetHours: number) => void;
  onRunBackup: (target: BackupTarget) => void;
  onClose: () => void;
}> = ({
  scrollWheelMode,
  externalPrograms,
  backupTargets,
  aiProviders,
  selectedAssetIds,
  onChangeScrollMode,
  onShiftSelectedDates,
  onRunBackup,
  onClose,
}) => {
  const [shiftHours, setShiftHours] = useState(0);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Settings className="w-4 h-4 text-blue-400" />
            Picasso Photo Manager — Settings, External Editors, Backup & BYOK AI
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {/* Viewer Navigation */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] flex items-center justify-between">
            <div>
              <div className="font-semibold">Full-Screen Mouse Scroll Wheel Behavior (F6)</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Trackpad inertia is automatically debounced; scroll pans when zoomed &gt;100%.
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

          {/* F10: External Editors */}
          <div className="space-y-2">
            <h3 className="font-semibold uppercase tracking-wider text-[10px] text-[var(--text-secondary)] flex items-center gap-1.5">
              <ExternalLink className="w-3.5 h-3.5" /> FastStone-Style External Programs (F10)
            </h3>
            <div className="space-y-1.5">
              {externalPrograms.map((p) => (
                <div
                  key={p.id}
                  className="p-2.5 rounded-lg bg-[var(--bg-elevated)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-semibold">{p.name}</div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate">{p.executablePath}</div>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-blue-500/20 text-blue-300 font-mono text-[11px]">
                    {p.shortcutKey || "—"}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* F11: Verified Selective Backup */}
          <div className="space-y-2">
            <h3 className="font-semibold uppercase tracking-wider text-[10px] text-[var(--text-secondary)] flex items-center gap-1.5">
              <CloudUpload className="w-3.5 h-3.5" /> Verified Selective Backup Targets (F11)
            </h3>
            <div className="space-y-1.5">
              {backupTargets.map((t) => (
                <div
                  key={t.id}
                  className="p-2.5 rounded-lg bg-[var(--bg-elevated)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-semibold">{t.name}</div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate">
                      {t.destinationUri} · {t.encryptionEnabled ? "Zero-Knowledge Encrypted" : "Checksum Verified"}
                    </div>
                  </div>
                  <button
                    onClick={() => onRunBackup(t)}
                    className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium shrink-0"
                  >
                    Run Incremental Backup
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* F12: BYOK AI Providers */}
          <div className="space-y-2">
            <h3 className="font-semibold uppercase tracking-wider text-[10px] text-[var(--text-secondary)] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-purple-400" /> Optional BYOK AI Providers (OS Credential Manager)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {aiProviders.map((p) => (
                <div key={p.id} className="p-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                  <div className="font-semibold">{p.displayName}</div>
                  <div className="text-[11px] text-[var(--text-muted)]">{p.modelName}</div>
                  <div className="mt-1.5 text-[10px] text-amber-300">
                    {p.hasKey ? "Key stored in Windows Credential Manager" : "Opt-in: No API key configured"}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* F22: Non-Destructive EXIF Date/Timezone Shifting */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] space-y-2">
            <div className="font-semibold flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-blue-400" /> Non-Destructive Date / Timezone Shift (F22)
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
