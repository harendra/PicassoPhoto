import React, { useEffect, useState } from "react";
import {
  X,
  FolderOpen,
  MapPin,
  Camera,
  Sparkles,
  Copy,
  Star,
  Heart,
  Users,
  Image as ImageIcon,
  CloudUpload,
  ExternalLink,
  RefreshCw,
  ScanSearch,
  Pencil,
  Check,
  Flag,
  Tag,
  Plus,
} from "lucide-react";
import { Asset, CloudBackupProvider, ColorLabel, QualityTier, SubjectCategory } from "../types";
import { backupProviderLabel, desktopApi, formatBytes, formatExifText, getAssetMediaUrl } from "../lib/api";
import { COLOR_LABELS, normalizeTagPath } from "../lib/smartAlbums";
import { SUBJECT_CATEGORIES, subjectCategoryLabel } from "../lib/subjectBurstSampler";
import { OsmLocationPicker } from "./MapView";
import { CloudBackedUpIcon } from "./CloudBackupIcons";

interface MetadataPanelProps {
  asset: Asset | null;
  selectedCount: number;
  presetBackupProvider?: CloudBackupProvider | null;
  isBackingUp?: boolean;
  onClose: () => void;
  onReveal: (assetId: string) => void;
  onUpdateAsset: (assetId: string, patch: Partial<Asset>) => void;
  onJumpToDuplicates: () => void;
  onOpenBatchLocation?: () => void;
  onBackupAssets?: (assetIds: string[]) => void;
  onSetSubjectCategory?: (category: SubjectCategory) => void;
  onSetSpeciesTag?: (speciesName: string) => void;
  onSearchBySpecies?: (speciesName: string, category: "birds" | "animals") => void;
  onSearchByPerson?: (personName: string) => void;
  allKnownTags?: string[];
  onAddTag?: (tagPath: string) => void;
  onRemoveTag?: (tagPath: string) => void;
  onSearchByTag?: (tagPath: string) => void;
  onOpenBatchMetadata?: () => void;
}

export const MetadataPanel: React.FC<MetadataPanelProps> = ({
  asset,
  selectedCount,
  presetBackupProvider = null,
  isBackingUp = false,
  onClose,
  onReveal,
  onUpdateAsset,
  onJumpToDuplicates,
  onOpenBatchLocation,
  onBackupAssets,
  onSetSubjectCategory,
  onSetSpeciesTag,
  onSearchBySpecies,
  onSearchByPerson,
  allKnownTags = [],
  onAddTag,
  onRemoveTag,
  onSearchByTag,
  onOpenBatchMetadata,
}) => {
  const [editingLocation, setEditingLocation] = useState(false);
  const [editingSpecies, setEditingSpecies] = useState(false);
  const [speciesDraft, setSpeciesDraft] = useState("");
  const [tagDraft, setTagDraft] = useState("");
  const [previewErr, setPreviewErr] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setPreviewErr(false);
    setRetryCount(0);
    setEditingLocation(false);
    setEditingSpecies(false);
    setSpeciesDraft(asset?.speciesName || "");
  }, [asset?.id, asset?.speciesName]);

  useEffect(() => {
    if (selectedCount > 1) {
      setEditingLocation(false);
    }
  }, [selectedCount]);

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
          title="Close Photo Info (I)"
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {!asset ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-[var(--text-muted)] space-y-2">
          <ImageIcon className="w-8 h-8 opacity-40" />
          <div className="font-medium text-[var(--text-secondary)]">No photo selected</div>
          <div>Click any photo to view its details, file path, and location.</div>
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
              title="Reveal in Explorer"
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

          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Pick (P)"
                onClick={() => onUpdateAsset(asset.id, { flag: asset.flag === "pick" ? "none" : "pick" })}
                className={`px-2 py-0.5 rounded text-[10px] font-medium flex items-center gap-1 ${
                  asset.flag === "pick"
                    ? "bg-emerald-600/25 text-emerald-300"
                    : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <Flag className="w-3 h-3" /> Pick
              </button>
              <button
                type="button"
                title="Reject (X)"
                onClick={() => onUpdateAsset(asset.id, { flag: asset.flag === "reject" ? "none" : "reject" })}
                className={`px-2 py-0.5 rounded text-[10px] font-medium flex items-center gap-1 ${
                  asset.flag === "reject"
                    ? "bg-rose-600/25 text-rose-300"
                    : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <X className="w-3 h-3" /> Reject
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              {COLOR_LABELS.map((c) => {
                const active = asset.colorLabel === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    title={`${c.label} (${c.key})`}
                    onClick={() =>
                      onUpdateAsset(asset.id, { colorLabel: active ? "" : (c.id as ColorLabel) })
                    }
                    className={`w-3.5 h-3.5 rounded-full transition ${c.dotClass} ${
                      active ? "ring-2 ring-white scale-110" : "opacity-45 hover:opacity-100"
                    }`}
                  />
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-[var(--text-secondary)]">Quality</span>
              <div className="flex gap-1">
                {(["hi", "mid", "low"] as QualityTier[]).map((tier) => (
                  <button
                    key={tier}
                    onClick={() => onUpdateAsset(asset.id, { qualityTier: tier, qualitySource: "user" })}
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      asset.qualityTier === tier
                        ? tier === "hi"
                          ? "bg-emerald-600 text-white"
                          : tier === "mid"
                          ? "bg-amber-600 text-white"
                          : "bg-rose-600 text-white"
                        : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {tier === "hi" ? "High" : tier === "mid" ? "Medium" : "Low"}
                  </button>
                ))}
              </div>
            </div>
            {(asset.qualityReason || asset.aiFocusReason) && (
              <div
                className={`text-[10px] ${
                  asset.qualityTier === "hi"
                    ? "text-emerald-400"
                    : asset.qualityTier === "mid"
                    ? "text-amber-300"
                    : asset.qualityTier === "low"
                    ? "text-rose-300"
                    : "text-[var(--text-muted)]"
                }`}
              >
                {asset.qualityReason || asset.aiFocusReason}
              </div>
            )}
          </div>
        </div>

        {/* Online Backup Status */}
        <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            {asset.backupStatus === "cloud" ? (
              <span className="font-semibold text-emerald-400 flex items-center gap-1.5 min-w-0">
                <CloudBackedUpIcon className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  Backed up{asset.backupProvider ? ` to ${backupProviderLabel(asset.backupProvider)}` : ""}
                </span>
              </span>
            ) : (
              <span className="text-[var(--text-secondary)] flex items-center gap-1.5">
                <CloudUpload className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                Not backed up online
              </span>
            )}

            {onBackupAssets && (
              <button
                type="button"
                disabled={isBackingUp}
                onClick={() => onBackupAssets([asset.id])}
                title={
                  presetBackupProvider
                    ? `Back up to ${backupProviderLabel(presetBackupProvider)}`
                    : "Configure Google Drive or Google Photos in Settings"
                }
                className="shrink-0 px-2 py-1 rounded bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] disabled:opacity-50 border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium flex items-center gap-1"
              >
                {isBackingUp ? (
                  <>
                    <RefreshCw className="w-3 h-3 animate-spin text-blue-400" /> Backing up...
                  </>
                ) : (
                  <>
                    <CloudUpload className="w-3 h-3 text-emerald-400" />
                    {asset.backupStatus === "cloud" ? "Backup Again" : "Backup"}
                  </>
                )}
              </button>
            )}
          </div>
          {asset.backupStatus === "cloud" && (asset.backedUpAt || asset.backupRemoteUrl) && (
            <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
              <span>
                {asset.backedUpAt ? `Completed ${new Date(asset.backedUpAt).toLocaleString()}` : "Online backup complete"}
              </span>
              {asset.backupRemoteUrl && (
                <button
                  type="button"
                  onClick={() => desktopApi.openBackupUrl(asset.backupRemoteUrl!)}
                  className="text-blue-400 hover:underline flex items-center gap-0.5 shrink-0"
                >
                  View <ExternalLink className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Camera & Details */}
        <div className="space-y-1.5">
          <div className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
            <Camera className="w-3.5 h-3.5" /> Camera &amp; Details
          </div>
          <div className="grid grid-cols-2 gap-y-1.5 text-[11px] bg-[var(--bg-elevated)] p-2.5 rounded-lg">
            <span className="text-[var(--text-muted)]">Date Taken</span>
            <span className="text-right">{new Date(asset.effectiveDate).toLocaleString()}</span>
            <span className="text-[var(--text-muted)]">Resolution</span>
            <span className="text-right">
              {asset.width} × {asset.height}
            </span>
            <span className="text-[var(--text-muted)]">File Size</span>
            <span className="text-right">{formatBytes(asset.fileSizeBytes)}</span>
            <span className="text-[var(--text-muted)]">Camera</span>
            <span className="text-right truncate">{formatExifText(asset.exif?.cameraModel) || "—"}</span>
            <span className="text-[var(--text-muted)]">Lens</span>
            <span className="text-right truncate" title={formatExifText(asset.exif?.lensModel)}>
              {formatExifText(asset.exif?.lensModel) || "—"}
            </span>
            <span className="text-[var(--text-muted)]">Exposure</span>
            <span className="text-right">
              {asset.exif?.focalLengthMm ? `${asset.exif.focalLengthMm}mm ` : ""}
              {asset.exif?.apertureF ? `f/${asset.exif.apertureF} ` : ""}
              {asset.exif?.shutterSpeed || ""} {asset.exif?.iso ? `ISO ${asset.exif.iso}` : ""}
            </span>
          </div>
        </div>

        {/* Location Editor */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-blue-400" /> Location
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
            <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] text-[11px] space-y-2">
              {asset.locationLat != null && asset.locationLon != null ? (
                <div>
                  <div className="font-medium">{asset.locationPlaceName || "Pinned Location"}</div>
                  <div className="text-[var(--text-muted)] mt-0.5">
                    {asset.locationLat.toFixed(4)}, {asset.locationLon.toFixed(4)}
                  </div>
                </div>
              ) : (
                <span className="text-[var(--text-muted)]">
                  {selectedCount > 1
                    ? `${selectedCount} photos selected. Assign one location to all of them at once.`
                    : 'No location set. Click "Assign Location" to place it on the map.'}
                </span>
              )}
              {selectedCount > 1 && onOpenBatchLocation && (
                <button
                  type="button"
                  onClick={onOpenBatchLocation}
                  className="w-full py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 transition"
                >
                  <MapPin className="w-3.5 h-3.5" /> Assign Location to All {selectedCount} Photos
                </button>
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

        {/* Subject Category */}
        {asset.mediaType !== "video" && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
                <ScanSearch className="w-3.5 h-3.5 text-blue-400" /> Subject
              </span>
            </div>
            <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] space-y-2 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold">
                  {asset.subjectCategory ? subjectCategoryLabel(asset.subjectCategory) : "Not classified yet"}
                </span>
                {selectedCount > 1 && onSetSubjectCategory && (
                  <span className="text-[10px] text-[var(--text-muted)]">Applies to all {selectedCount}</span>
                )}
              </div>
              {onSetSubjectCategory && (
                <div className="grid grid-cols-2 gap-1.5">
                  {SUBJECT_CATEGORIES.map((c) => {
                    const active = asset.subjectCategory === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => onSetSubjectCategory(c.id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium border transition ${
                          active
                            ? "bg-blue-600/20 border-blue-500/60 text-blue-300 font-semibold"
                            : "bg-[var(--bg-panel)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-blue-500/40"
                        }`}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Bird & Animal Species / Family Tag */}
              {(asset.subjectCategory === "birds" || asset.subjectCategory === "animals") && (
                <div className="pt-2 mt-1 border-t border-[var(--border-subtle)] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      {asset.speciesLevel === "family" ? "Wildlife Family" : "Species"}
                    </span>
                    {onSetSpeciesTag && !editingSpecies && (
                      <button
                        type="button"
                        onClick={() => {
                          setSpeciesDraft(asset.speciesName || "");
                          setEditingSpecies(true);
                        }}
                        className="text-[10px] text-blue-400 hover:underline flex items-center gap-0.5"
                      >
                        <Pencil className="w-2.5 h-2.5" /> {asset.speciesName ? "Edit" : "Add"}
                      </button>
                    )}
                  </div>

                  {editingSpecies ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        onSetSpeciesTag?.(speciesDraft);
                        setEditingSpecies(false);
                      }}
                      className="flex items-center gap-1"
                    >
                      <input
                        value={speciesDraft}
                        onChange={(e) => setSpeciesDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setEditingSpecies(false);
                          }
                        }}
                        placeholder="e.g. Warbler, California Gull..."
                        autoFocus
                        className="flex-1 min-w-0 bg-[var(--bg-panel)] border border-blue-500 rounded-md px-2 py-1 text-[11px] outline-none"
                      />
                      <button
                        type="submit"
                        title="Save species tag"
                        className="p-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white shrink-0"
                      >
                        <Check className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingSpecies(false)}
                        title="Cancel"
                        className="p-1 rounded-md bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] text-[var(--text-muted)] shrink-0"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </form>
                  ) : asset.speciesName ? (
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onSearchBySpecies?.(
                              asset.speciesName!,
                              asset.subjectCategory as "birds" | "animals"
                            )
                          }
                          title={`View all ${asset.speciesName} photos in Timeline`}
                          className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold transition ${
                            asset.subjectCategory === "birds"
                              ? "bg-sky-500/15 hover:bg-sky-500/25 border-sky-500/40 text-sky-300"
                              : "bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-300"
                          }`}
                        >
                          {asset.speciesName}
                        </button>
                        {asset.speciesLevel === "species" &&
                          asset.speciesFamily &&
                          asset.speciesFamily.toLowerCase() !== asset.speciesName.toLowerCase() && (
                            <span className="text-[10px] text-[var(--text-muted)]">
                              Family: {asset.speciesFamily}
                            </span>
                          )}
                        {asset.speciesLevel === "family" && (
                          <span className="text-[10px] text-[var(--text-muted)]">
                            Family fallback
                          </span>
                        )}
                      </div>
                      {asset.speciesGeoRegion && (
                        <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
                          <MapPin className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                          <span>Region used: {asset.speciesGeoRegion}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[10px] text-[var(--text-muted)]">
                      {asset.speciesScanned ? "No confident species match" : "Pending species detection"}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* People & AI Analysis (F12, F17) */}
        {asset.peopleNames.length > 0 && (
          <div className="space-y-1.5">
            <div className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-rose-400" /> People
            </div>
            <div className="flex flex-wrap gap-1.5">
              {asset.peopleNames.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onSearchByPerson?.(p)}
                  title={`Search all photos of ${p}`}
                  className="px-2.5 py-0.5 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 text-[11px] font-medium transition"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Hierarchical Tags & Metadata (F19, F21) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
              <Tag className="w-3.5 h-3.5 text-blue-400" /> Tags
            </span>
            {onOpenBatchMetadata && (
              <button
                type="button"
                onClick={onOpenBatchMetadata}
                className="text-[11px] text-blue-400 hover:underline"
              >
                {selectedCount > 1 ? `Edit ${selectedCount}…` : "Metadata…"}
              </button>
            )}
          </div>
          <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] space-y-2 text-[11px]">
            {(asset.title || asset.creator || asset.copyright) && (
              <div className="space-y-0.5 pb-1.5 border-b border-[var(--border-subtle)] text-[11px]">
                {asset.title && <div className="font-semibold">{asset.title}</div>}
                {asset.creator && <div className="text-[var(--text-secondary)]">By {asset.creator}</div>}
                {asset.copyright && <div className="text-[var(--text-muted)] text-[10px]">{asset.copyright}</div>}
              </div>
            )}

            {(asset.tags || []).length > 0 && (
              <div className="flex flex-wrap gap-1">
                {(asset.tags || []).map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => onSearchByTag?.(t)}
                      className="hover:text-blue-400 transition"
                    >
                      {t}
                    </button>
                    {onRemoveTag && (
                      <button
                        type="button"
                        onClick={() => onRemoveTag(t)}
                        className="text-[var(--text-muted)] hover:text-rose-400"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}

            {onAddTag && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = normalizeTagPath(tagDraft);
                  if (!clean) return;
                  onAddTag(clean);
                  setTagDraft("");
                }}
                className="flex items-center gap-1"
              >
                <input
                  list="picasso-known-tags"
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  placeholder="Add tag (e.g. Wildlife > Birds)"
                  className="flex-1 min-w-0 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-md px-2 py-1 text-[11px] outline-none focus:border-blue-500"
                />
                <datalist id="picasso-known-tags">
                  {allKnownTags.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
                <button
                  type="submit"
                  title="Add tag"
                  className="p-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </div>
        </div>

        {(asset.aiSubject || asset.aiKeywords.length > 0) && (
          <div className="space-y-1.5">
            <div className="font-semibold text-[var(--text-secondary)] uppercase tracking-wider text-[10px] flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-purple-400" /> Photo Tags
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
