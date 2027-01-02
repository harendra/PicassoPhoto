import React, { useState } from "react";
import {
  Users,
  FolderHeart,
  Trash2,
  RotateCcw,
  Plus,
  Sparkles,
  ShieldAlert,
} from "lucide-react";
import { Album, Asset, PersonCluster } from "../types";
import { formatBytes, getAssetMediaUrl } from "../lib/api";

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

/* ================= ALBUMS ================= */
export const AlbumsView: React.FC<{
  albums: Album[];
  assets: Asset[];
  onCreateAlbum: (name: string) => void;
  onSelectAlbum: (album: Album) => void;
}> = ({ albums, assets, onCreateAlbum, onSelectAlbum }) => {
  const [newName, setNewName] = useState("");
  const active = assets.filter((a) => !a.isTrashed);

  const countForAlbum = (alb: Album) => {
    if (!alb.isSmart) return active.filter((a) => alb.assetIds.includes(a.id)).length;
    if (alb.smartRule?.includes("rating >= 5")) return active.filter((a) => a.rating >= 5 || a.isFavorite).length;
    return active.filter((a) => a.qualityTier === "low" || a.qualityTier === "mid").length;
  };

  return (
    <div className="p-6 overflow-y-auto h-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <FolderHeart className="w-5 h-5 text-pink-400" /> Albums
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Organize your photos into collections without copying files.
          </p>
        </div>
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
            <Plus className="w-3.5 h-3.5" /> Create Album
          </button>
        </form>
      </div>

      {albums.length === 0 ? (
        <div className="p-10 text-center rounded-xl border border-dashed border-[var(--border-subtle)] text-sm text-[var(--text-secondary)]">
          No albums yet. Select photos and create an album above to group them together.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {albums.map((alb) => {
            const cover = active.find((a) => alb.assetIds.includes(a.id)) || active[0];
            return (
              <button
                key={alb.id}
                onClick={() => onSelectAlbum(alb)}
                className="text-left rounded-xl overflow-hidden bg-[var(--bg-panel)] border border-[var(--border-subtle)] hover:border-blue-500 transition"
              >
                <div className="h-36 bg-black/40 relative">
                  {cover && <img src={getAssetMediaUrl(cover, "thumb")} alt={alb.name} className="w-full h-full object-cover" />}
                  {alb.isSmart && (
                    <span className="absolute top-2 right-2 text-[10px] px-2 py-0.5 rounded-full bg-purple-600/90 text-white font-semibold flex items-center gap-1">
                      <Sparkles className="w-3 h-3" /> Smart
                    </span>
                  )}
                </div>
                <div className="p-3">
                  <div className="font-semibold text-sm">{alb.name}</div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                    {countForAlbum(alb)} items{alb.description ? ` · ${alb.description}` : ""}
                  </div>
                </div>
              </button>
            );
          })}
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
