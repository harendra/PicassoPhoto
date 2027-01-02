import React, { useState } from "react";
import {
  Users,
  FolderHeart,
  Trash2,
  RotateCcw,
  Plus,
  Sparkles,
  ShieldAlert,
  Pencil,
  X,
} from "lucide-react";
import {
  Album,
  Asset,
  ColorLabel,
  CullingFlag,
  DominantColorSwatch,
  PersonCluster,
  QualityTier,
  SmartAlbumRules,
  SubjectCategory,
} from "../types";
import { formatBytes, getAssetMediaUrl } from "../lib/api";
import {
  COLOR_LABELS,
  DOMINANT_COLOR_SWATCHES,
  matchesAlbum,
  matchesSmartAlbumRules,
  summarizeSmartRules,
} from "../lib/smartAlbums";

export { AnalyticsDashboard as StatsDashboard } from "./AnalyticsDashboard";

/* ================= PEOPLE VIEW ================= */
export const PeopleView: React.FC<{
  people: PersonCluster[];
  assets: Asset[];
  onRenamePerson: (id: string, name: string) => void;
  onFilterByPerson: (name: string) => void;
}> = ({ people, assets, onRenamePerson, onFilterByPerson }) => {
  return (
    <div className="p-6 overflow-y-auto h-full space-y-5">
      <div>
        <h2 className="text-xl font-bold flex items-center gap-2">
          <Users className="w-5 h-5 text-blue-400" /> People
        </h2>
        <p className="text-xs text-[var(--text-secondary)]">
          Click a person to filter matching photos.
        </p>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
        {people.map((p) => {
          const cover = assets.find((a) => a.id === p.coverAssetId && !a.isTrashed);
          const count = assets.filter((a) => !a.isTrashed && a.peopleNames.includes(p.name)).length;
          return (
            <div
              key={p.id}
              className="p-4 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] flex flex-col items-center gap-2.5 hover:border-blue-500/60 transition"
            >
              <button
                onClick={() => onFilterByPerson(p.name)}
                className="w-24 h-24 rounded-full overflow-hidden border-2 border-blue-500/50 bg-[var(--bg-elevated)]"
              >
                {cover && <img src={getAssetMediaUrl(cover, "thumb")} alt={p.name} className="w-full h-full object-cover" />}
              </button>
              <input
                value={p.name}
                onChange={(e) => onRenamePerson(p.id, e.target.value)}
                className="text-center text-sm font-semibold bg-transparent border-b border-transparent focus:border-blue-500 outline-none w-full"
              />
              <span className="text-[11px] text-[var(--text-secondary)]">{count} photos</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* ================= ALBUMS & DYNAMIC SMART ALBUMS (F19) ================= */
export const AlbumsView: React.FC<{
  albums: Album[];
  assets: Asset[];
  allYears?: string[];
  allKnownTags?: string[];
  onCreateAlbum: (name: string) => void;
  onSaveSmartAlbum?: (album: Album) => void;
  onDeleteAlbum?: (albumId: string) => void;
  onSelectAlbum: (album: Album) => void;
}> = ({
  albums,
  assets,
  allYears = [],
  allKnownTags = [],
  onCreateAlbum,
  onSaveSmartAlbum,
  onDeleteAlbum,
  onSelectAlbum,
}) => {
  const [newName, setNewName] = useState("");
  const [editingSmart, setEditingSmart] = useState<{ id?: string; name: string; rules: SmartAlbumRules } | null>(null);
  const active = React.useMemo(() => assets.filter((a) => !a.isTrashed), [assets]);

  const matchingForAlbum = (alb: Album) => active.filter((a) => matchesAlbum(a, alb));

  const previewSmartCount = React.useMemo(() => {
    if (!editingSmart) return 0;
    return active.filter((a) => matchesSmartAlbumRules(a, editingSmart.rules)).length;
  }, [active, editingSmart]);

  return (
    <div className="p-6 overflow-y-auto h-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <FolderHeart className="w-5 h-5 text-pink-400" /> Albums
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Collections and live Smart Albums without duplicating files.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newName.trim()) return;
              onCreateAlbum(newName.trim());
              setNewName("");
            }}
            className="flex gap-2"
          >
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New album name..."
              className="bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-xs outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Album
            </button>
          </form>
          {onSaveSmartAlbum && (
            <button
              type="button"
              onClick={() =>
                setEditingSmart({
                  name: "",
                  rules: { excludeScreenshots: true },
                })
              }
              className="px-3 py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 border border-purple-500/40 text-purple-300 text-xs font-medium flex items-center gap-1"
            >
              <Sparkles className="w-3.5 h-3.5" /> Smart Album
            </button>
          )}
        </div>
      </div>

      {albums.length === 0 ? (
        <div className="p-10 text-center rounded-xl border border-dashed border-[var(--border-subtle)] text-sm text-[var(--text-secondary)]">
          No albums yet. Create a manual album or a live Smart Album above.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {albums.map((alb) => {
            const matched = matchingForAlbum(alb);
            const cover = matched[0];
            const subtitle = alb.isSmart && alb.smartRules
              ? summarizeSmartRules(alb.smartRules)
              : alb.description;
            return (
              <div
                key={alb.id}
                onClick={() => onSelectAlbum(alb)}
                className="group relative cursor-pointer text-left rounded-xl overflow-hidden bg-[var(--bg-panel)] border border-[var(--border-subtle)] hover:border-blue-500 transition"
              >
                <div className="h-36 bg-black/40 relative">
                  {cover && (
                    <img
                      src={getAssetMediaUrl(cover, "thumb")}
                      alt={alb.name}
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                  )}
                  {alb.isSmart && (
                    <span className="absolute top-2 left-2 text-[10px] px-2 py-0.5 rounded-full bg-purple-600/90 text-white font-semibold flex items-center gap-1">
                      <Sparkles className="w-3 h-3" /> Smart
                    </span>
                  )}
                  <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 flex items-center gap-1 transition">
                    {alb.isSmart && onSaveSmartAlbum && (
                      <button
                        type="button"
                        title="Edit Smart Album"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingSmart({
                            id: alb.id,
                            name: alb.name,
                            rules: alb.smartRules || {},
                          });
                        }}
                        className="p-1.5 rounded-lg bg-black/75 hover:bg-blue-600 text-white"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    {onDeleteAlbum && (
                      <button
                        type="button"
                        title="Delete Album"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteAlbum(alb.id);
                        }}
                        className="p-1.5 rounded-lg bg-black/75 hover:bg-rose-600 text-white"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="p-3">
                  <div className="font-semibold text-sm truncate">{alb.name}</div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-0.5 truncate">
                    {matched.length.toLocaleString()} {matched.length === 1 ? "item" : "items"}
                    {subtitle ? ` · ${subtitle}` : ""}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Clean Minimalistic Smart Album Builder Modal */}
      {editingSmart && onSaveSmartAlbum && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <Sparkles className="w-4 h-4 text-purple-400" />
                {editingSmart.id ? "Edit Smart Album" : "New Smart Album"}
              </div>
              <button onClick={() => setEditingSmart(null)} className="p-1 rounded hover:bg-[var(--bg-hover)]">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3.5 text-xs">
              <div className="space-y-1">
                <label className="text-[var(--text-secondary)] font-medium">Name</label>
                <input
                  value={editingSmart.name}
                  onChange={(e) => setEditingSmart({ ...editingSmart, name: e.target.value })}
                  placeholder="e.g. Best Bird Photos 2026"
                  autoFocus
                  className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Subject</label>
                  <select
                    value={editingSmart.rules.subject || "any"}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, subject: e.target.value as SubjectCategory | "any" },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="any">Any</option>
                    <option value="birds">Birds</option>
                    <option value="animals">Animals</option>
                    <option value="people">People</option>
                    <option value="landscape">Landscape</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Min Rating</label>
                  <select
                    value={editingSmart.rules.minRating || 0}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, minRating: Number(e.target.value) || undefined },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value={0}>Any</option>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}★ and above
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Flag</label>
                  <select
                    value={editingSmart.rules.flag || "any"}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, flag: e.target.value as CullingFlag | "any" },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="any">Any</option>
                    <option value="pick">Picked</option>
                    <option value="reject">Rejected</option>
                    <option value="none">Unflagged</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Focus Quality</label>
                  <select
                    value={editingSmart.rules.qualityTier || "any"}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, qualityTier: e.target.value as QualityTier | "any" },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="any">Any</option>
                    <option value="hi">High</option>
                    <option value="mid">Medium</option>
                    <option value="low">Low</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Color Label</label>
                  <select
                    value={editingSmart.rules.colorLabel || "any"}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, colorLabel: e.target.value as ColorLabel | "any" },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="any">Any</option>
                    {COLOR_LABELS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Dominant Color</label>
                  <select
                    value={editingSmart.rules.dominantColor || "any"}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: {
                          ...editingSmart.rules,
                          dominantColor: e.target.value as DominantColorSwatch | "any",
                        },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="any">Any</option>
                    {DOMINANT_COLOR_SWATCHES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Media Type</label>
                  <select
                    value={editingSmart.rules.mediaType || "all"}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: {
                          ...editingSmart.rules,
                          mediaType: e.target.value as "all" | "raw" | "processed" | "video",
                        },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="all">All</option>
                    <option value="raw">RAW</option>
                    <option value="processed">Processed (JPEG/PNG)</option>
                    <option value="video">Videos</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Year</label>
                  <select
                    value={editingSmart.rules.year || "all"}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, year: e.target.value },
                      })
                    }
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  >
                    <option value="all">Any Year</option>
                    {allYears.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Tag (includes children)</label>
                  <input
                    list="smart-album-tags"
                    value={editingSmart.rules.tagPrefix || ""}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, tagPrefix: e.target.value },
                      })
                    }
                    placeholder="e.g. Wildlife > Birds"
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  />
                  <datalist id="smart-album-tags">
                    {allKnownTags.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--text-secondary)]">Person / Species / Camera</label>
                  <input
                    value={editingSmart.rules.query || ""}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, query: e.target.value },
                      })
                    }
                    placeholder="e.g. Alice + Nikon"
                    className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingSmart.rules.favoriteOnly)}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, favoriteOnly: e.target.checked },
                      })
                    }
                    className="accent-blue-500"
                  />
                  <span>Favorites only</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingSmart.rules.unbackedUpOnly)}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, unbackedUpOnly: e.target.checked },
                      })
                    }
                    className="accent-blue-500"
                  />
                  <span>Not backed up</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingSmart.rules.excludeScreenshots)}
                    onChange={(e) =>
                      setEditingSmart({
                        ...editingSmart,
                        rules: { ...editingSmart.rules, excludeScreenshots: e.target.checked },
                      })
                    }
                    className="accent-blue-500"
                  />
                  <span>Exclude screenshots</span>
                </label>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--text-secondary)]">
                Matches <strong>{previewSmartCount.toLocaleString()}</strong>{" "}
                {previewSmartCount === 1 ? "photo" : "photos"}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingSmart(null)}
                  className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!editingSmart.name.trim()}
                  onClick={() => {
                    onSaveSmartAlbum({
                      id: editingSmart.id || `smart-${Date.now()}`,
                      name: editingSmart.name.trim(),
                      description: summarizeSmartRules(editingSmart.rules),
                      isSmart: true,
                      smartRules: editingSmart.rules,
                      assetIds: [],
                    });
                    setEditingSmart(null);
                  }}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold"
                >
                  Save Smart Album
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/* ================= RECENTLY DELETED / TRASH VIEW ================= */
export const TrashView: React.FC<{
  trashedAssets: Asset[];
  onRestore: (ids: string[]) => void;
  onEmptyTrash: () => void;
}> = ({ trashedAssets, onRestore, onEmptyTrash }) => {
  const totalBytes = trashedAssets.reduce((s, a) => s + a.fileSizeBytes, 0);

  return (
    <div className="p-6 overflow-y-auto h-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <Trash2 className="w-5 h-5 text-rose-400" /> Recently Deleted
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Deleted items stay here until you restore them or empty the Trash.
          </p>
        </div>
        {trashedAssets.length > 0 && (
          <div className="flex gap-2">
            <button
              onClick={() => onRestore(trashedAssets.map((a) => a.id))}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Restore All
            </button>
            <button
              onClick={onEmptyTrash}
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center gap-1"
            >
              <ShieldAlert className="w-3.5 h-3.5" /> Empty Trash ({formatBytes(totalBytes)})
            </button>
          </div>
        )}
      </div>

      {trashedAssets.length === 0 ? (
        <div className="p-10 text-center rounded-xl border border-dashed border-[var(--border-subtle)] text-sm text-[var(--text-secondary)]">
          Trash is empty.
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {trashedAssets.map((a) => (
            <div
              key={a.id}
              className="rounded-xl overflow-hidden bg-[var(--bg-panel)] border border-[var(--border-subtle)] flex flex-col"
            >
              <div className="aspect-[4/3] bg-black/40 relative">
                <img src={getAssetMediaUrl(a, "thumb")} alt={a.fileName} className="w-full h-full object-cover opacity-75" />
              </div>
              <div className="p-2.5 text-xs space-y-1.5">
                <div className="font-medium truncate">{a.fileName}</div>
                <div className="text-[10px] text-[var(--text-muted)]">{formatBytes(a.fileSizeBytes)}</div>
                <button
                  onClick={() => onRestore([a.id])}
                  className="w-full py-1 rounded bg-[var(--bg-elevated)] hover:bg-emerald-600 hover:text-white text-[11px] font-medium flex items-center justify-center gap-1 transition"
                >
                  <RotateCcw className="w-3 h-3" /> Restore
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
