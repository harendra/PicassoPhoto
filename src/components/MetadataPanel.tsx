import React, { useEffect, useState } from "react";
import {
  X,
  FolderOpen,
  MapPin,
  Camera,
  Sparkles,
  Copy,
  Cloud,
  HardDrive,
  Star,
  Heart,
  Users,
  Image as ImageIcon,
} from "lucide-react";
import { Asset, QualityTier } from "../types";
import { formatBytes, getAssetMediaUrl } from "../lib/api";
import { OsmLocationPicker } from "./MapView";

interface MetadataPanelProps {
  asset: Asset | null;
  selectedCount: number;
  onClose: () => void;
  onReveal: (assetId: string) => void;
  onUpdateAsset: (assetId: string, patch: Partial<Asset>) => void;
  onJumpToDuplicates: () => void;
  onOpenBatchLocation?: () => void;
}

export const MetadataPanel: React.FC<MetadataPanelProps> = ({
  asset,
  selectedCount,
  onClose,
  onReveal,
  onUpdateAsset,
  onJumpToDuplicates,
  onOpenBatchLocation,
}) => {
  const [editingLocation, setEditingLocation] = useState(false);
  const [previewErr, setPreviewErr] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setPreviewErr(false);
    setRetryCount(0);
    setEditingLocation(false);
  }, [asset?.id]);

  // Retry once on transient thumbnail load failure so sidebar preview stays reliable
  useEffect(() => {
    if (!previewErr || retryCount >= 2 || !asset || asset.mediaType === "video") return;
    const timer = window.setTimeout(() => {
      setRetryCount((c) => c + 1);
      setPreviewErr(false);
    }, retryCount === 0 ? 700 : 1800);
    return () => window.clearTimeout(timer);
  }, [previewErr, retryCount, asset]);

  const baseThumbUrl = asset && asset.mediaType !== "video" ? getAssetMediaUrl(asset, "thumb") : "";
  const thumbUrl =
    baseThumbUrl && retryCount > 0
      ? `${baseThumbUrl}${baseThumbUrl.includes("?") ? "&" : "?"}mr=${retryCount}`
      : baseThumbUrl;

  return (
    <aside className="w-80 shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-panel)] flex flex-col h-full overflow-hidden">
      <div className="h-11 px-3.5 flex items-center justify-between border-b border-[var(--border-subtle)]">
        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Photo Info {selectedCount > 1 ? `(${selectedCount} selected)` : ""}
        </span>
        <button
          onClick={onClose}
          title="Close Metadata Panel (Stays closed during selection until reopened with I)"
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {!asset ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-[var(--text-muted)] space-y-2">
          <ImageIcon className="w-8 h-8 opacity-40" />
          <div className="font-medium text-[var(--text-secondary)]">No photo selected</div>
          <div>Click any photo in the grid to inspect its EXIF metadata, file path, and location.</div>
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
        {/* Preview & File Name */}
        <div className="space-y-2">
          <div className="aspect-[3/2] w-full rounded-lg overflow-hidden bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
            {asset.mediaType !== "video" && thumbUrl && !previewErr ? (
              <img
                key={`${asset.id}-${retryCount}`}
                src={thumbUrl}
                alt=""
                decoding="async"
                onError={() => setPreviewErr(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="flex flex-col items-center gap-1 text-[var(--text-muted)]">
                <ImageIcon className="w-6 h-6 opacity-60" />
                <span className="text-[10px] uppercase tracking-wider">{asset.mediaType}</span>
              </div>
            )}
          </div>
          <div className="font-semibold text-sm truncate" title={asset.fileName}>
            {asset.fileName}
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span className="truncate" title={asset.filePath}>
              {asset.filePath}
            </span>
            <button
              onClick={() => onReveal(asset.id)}
              title="Open Containing Folder in OS File Manager (F15)"
              className="shrink-0 px-2 py-1 rounded bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] flex items-center gap-1"
            >
              <FolderOpen className="w-3.5 h-3.5 text-blue-400" /> Reveal
            </button>
          </div>
        </div>

        {/* Duplicate Alert (F9) */}
        {asset.duplicateCount > 0 && (
          <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <Copy className="w-3.5 h-3.5" /> Duplicate Detected ({asset.duplicateCount} copy)
            </div>
            <button onClick={onJumpToDuplicates} className="text-[11px] underline text-amber-300">
              Review & resolve in Duplicates View
            </button>
          </div>
        )}

        {/* Creative Culling & Canonical Quality Tier (F14, F19) */}
        <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] space-y-2.5">
          <div className="flex items-center justify-between">
            <button
              onClick={() => onUpdateAsset(asset.id, { isFavorite: !asset.isFavorite })}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium ${
                asset.isFavorite ? "bg-rose-500/20 text-rose-400" : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${asset.isFavorite ? "fill-current" : ""}`} />
              {asset.isFavorite ? "Favorited" : "Favorite"}
            </button>
            <div className="flex items-center gap-0.5">
              {[1, 2, 3, 4, 5].map((s) => (
                <button key={s} onClick={() => onUpdateAsset(asset.id, { rating: asset.rating === s ? 0 : s })}>
                  <Star
                    className={`w-3.5 h-3.5 ${
                      s <= asset.rating ? "text-amber-400 fill-amber-400" : "text-[var(--text-muted)]"
                    }`}
                  />
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-[11px] text-[var(--text-secondary)]">
              Quality ({asset.qualitySource === "user" ? "User Override" : asset.qualitySource.toUpperCase()})
            </span>
            <div className="flex gap-1">
              {(["hi", "mid", "low"] as QualityTier[]).map((tier) => (
                <button
                  key={tier}
                  onClick={() => onUpdateAsset(asset.id, { qualityTier: tier, qualitySource: "user" })}
                  className={`px-2 py-0.5 rounded uppercase text-[10px] font-bold ${
                    asset.qualityTier === tier
                      ? tier === "hi"
                        ? "bg-emerald-600 text-white"
                        : tier === "mid"
                        ? "bg-amber-600 text-white"
                        : "bg-rose-600 text-white"
                      : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  {tier}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Camera & Technical EXIF */}
        <div className="space-y-1.5">
          <div className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
            <Camera className="w-3.5 h-3.5" /> Capture & EXIF
          </div>
          <div className="grid grid-cols-2 gap-y-1.5 text-[11px] bg-[var(--bg-elevated)] p-2.5 rounded-lg">
            <span className="text-[var(--text-muted)]">Date ({asset.effectiveDateSource})</span>
            <span className="text-right">{new Date(asset.effectiveDate).toLocaleString()}</span>
            <span className="text-[var(--text-muted)]">Resolution</span>
            <span className="text-right">
              {asset.width} × {asset.height}
            </span>
            <span className="text-[var(--text-muted)]">File Size</span>
            <span className="text-right">{formatBytes(asset.fileSizeBytes)}</span>
            <span className="text-[var(--text-muted)]">Camera</span>
            <span className="text-right truncate">{asset.exif?.cameraModel || "—"}</span>
            <span className="text-[var(--text-muted)]">Lens</span>
            <span className="text-right truncate" title={asset.exif?.lensModel}>
              {asset.exif?.lensModel || "—"}
            </span>
            <span className="text-[var(--text-muted)]">Exposure</span>
            <span className="text-right">
              {asset.exif?.focalLengthMm ? `${asset.exif.focalLengthMm}mm ` : ""}
              {asset.exif?.apertureF ? `f/${asset.exif.apertureF} ` : ""}
              {asset.exif?.shutterSpeed || ""} {asset.exif?.iso ? `ISO ${asset.exif.iso}` : ""}
            </span>
            <span className="text-[var(--text-muted)]">Backup Status</span>
            <span className="text-right flex items-center justify-end gap-1">
              {asset.backupStatus === "cloud" ? (
                <>
                  <Cloud className="w-3.5 h-3.5 text-emerald-400" /> Cloud Verified
                </>
              ) : asset.backupStatus === "disk" ? (
                <>
                  <HardDrive className="w-3.5 h-3.5 text-blue-400" /> Disk Backed Up
                </>
              ) : (
                <span className="text-[var(--text-muted)]">Pending</span>
              )}
            </span>
          </div>
        </div>

        {/* Location & OpenStreetMap Editor (F16) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-blue-400" /> Location (OpenStreetMap)
            </span>
            {selectedCount > 1 && onOpenBatchLocation ? (
              <button
                onClick={onOpenBatchLocation}
                className="text-[11px] text-blue-400 hover:underline font-medium"
              >
                Assign to all {selectedCount}…
              </button>
            ) : (
              <button
                onClick={() => setEditingLocation((v) => !v)}
                className="text-[11px] text-blue-400 hover:underline"
              >
                {editingLocation ? "Done" : asset.locationLat != null ? "Edit Pin" : "Assign Location"}
              </button>
            )}
          </div>

          {!editingLocation ? (
            <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] text-[11px]">
              {asset.locationLat != null && asset.locationLon != null ? (
                <div>
                  <div className="font-medium">{asset.locationPlaceName || "Geotagged Location"}</div>
                  <div className="text-[var(--text-muted)] mt-0.5">
                    {asset.locationLat.toFixed(4)}, {asset.locationLon.toFixed(4)} ({asset.locationSource || "exif"})
                  </div>
                </div>
              ) : (
                <span className="text-[var(--text-muted)]">No GPS geodata present. Click "Assign Location" to pin on OpenStreetMap.</span>
              )}
            </div>
          ) : (
            <OsmLocationPicker
              lat={asset.locationLat}
              lon={asset.locationLon}
              placeName={asset.locationPlaceName}
              onChange={(lat, lon, placeName) =>
                onUpdateAsset(asset.id, {
                  locationLat: lat,
                  locationLon: lon,
                  locationSource: "user",
                  locationPlaceName: placeName,
                })
              }
            />
          )}
        </div>

        {/* People & AI Analysis (F12, F17) */}
        {asset.peopleNames.length > 0 && (
          <div className="space-y-1.5">
            <div className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
              <Users className="w-3.5 h-3.5" /> People
            </div>
            <div className="flex flex-wrap gap-1.5">
              {asset.peopleNames.map((p) => (
                <span key={p} className="px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 text-[11px]">
                  {p}
                </span>
              ))}
            </div>
          </div>
        )}

        {(asset.aiSubject || asset.aiKeywords.length > 0) && (
          <div className="space-y-1.5">
            <div className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-purple-400" /> AI Metadata (Saved Offline)
            </div>
            <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] space-y-1.5 text-[11px]">
              {asset.aiSubject && <div className="font-semibold">{asset.aiSubject}</div>}
              {asset.aiCaption && <div className="text-[var(--text-secondary)]">{asset.aiCaption}</div>}
              {asset.aiFocusReason && <div className="text-emerald-400">Focus: {asset.aiFocusReason}</div>}
              <div className="flex flex-wrap gap-1 pt-1">
                {asset.aiKeywords.map((kw) => (
                  <span key={kw} className="px-1.5 py-0.5 rounded bg-[var(--bg-panel)] text-[var(--text-secondary)]">
                    #{kw}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      )}
    </aside>
  );
};
