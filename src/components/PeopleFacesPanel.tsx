import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  GitMerge,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  ScanFace,
  Square,
  User,
  X,
} from "lucide-react";
import type { Asset, FaceDetectionProgress, PersonCluster } from "../types";
import { getAssetMediaUrl } from "../lib/api";

interface PeopleFacesPanelProps {
  people: PersonCluster[];
  allAssets: Asset[];
  selectedPersonId: string | null;
  onSelectPerson: (personId: string | null) => void;
  faceProgress: FaceDetectionProgress;
  isFaceDetecting: boolean;
  peoplePhotosTotal: number;
  unscannedPeoplePhotos: number;
  onRunFaceDetection: (options?: { forceRescan?: boolean }) => void;
  onPauseFaceDetection: () => void;
  onResumeFaceDetection: () => void;
  onStopFaceDetection: () => void;
  onRenamePerson: (personId: string, name: string) => void;
  onMergePeople: (sourcePersonId: string, targetPersonId: string) => void;
}

const PersonFaceCard: React.FC<{
  person: PersonCluster;
  allPeople: PersonCluster[];
  coverAsset: Asset | null;
  selected: boolean;
  onSelect: () => void;
  onRename: (name: string) => void;
  onMergeInto: (targetPersonId: string) => void;
}> = ({ person, allPeople, coverAsset, selected, onSelect, onRename, onMergeInto }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(person.isNamed ? person.name : "");
  const [merging, setMerging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) {
      setDraft(person.isNamed ? person.name : "");
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 10);
    }
  }, [editing, person.isNamed, person.name]);

  const commitName = () => {
    const cleaned = draft.trim();
    if (cleaned && cleaned !== person.name) {
      onRename(cleaned);
    } else if (!cleaned && person.isNamed) {
      onRename("");
    }
    setEditing(false);
  };

  const photoCount = person.assetCount ?? person.assetIds.length;
  const avatarSrc = person.avatarDataUrl || (coverAsset ? getAssetMediaUrl(coverAsset, "thumb") : "");
  const mergeTargets = allPeople.filter((p) => p.id !== person.id);

  return (
    <div
      className={`group relative rounded-2xl p-3 border transition flex flex-col items-center gap-2 bg-[var(--bg-elevated)]/55 ${
        selected
          ? "border-rose-400 ring-2 ring-rose-500/30 bg-rose-500/10"
          : "border-[var(--border-subtle)] hover:border-blue-400/55"
      }`}
    >
      {/* Merge Duplicate Person Button (hover-revealed when >= 2 people exist) */}
      {mergeTargets.length > 0 && !editing && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMerging((v) => !v);
          }}
          title="Merge this face cluster into another person"
          className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 p-1 rounded-md bg-[var(--bg-panel)]/90 hover:bg-blue-600 hover:text-white border border-[var(--border-subtle)] text-[var(--text-muted)] transition"
        >
          <GitMerge className="w-3 h-3" />
        </button>
      )}

      {/* Circular Sharp In-Focus Face Avatar */}
      <button
        type="button"
        onClick={onSelect}
        title={
          person.bestSharpness && person.bestSharpness > 0
            ? `${person.name} · Sharpest in-focus face sample (click to filter photos)`
            : `${person.name} (click to filter photos)`
        }
        className={`relative w-24 h-24 rounded-full overflow-hidden border-2 transition-transform group-hover:scale-[1.03] bg-[var(--bg-panel)] flex items-center justify-center shrink-0 ${
          selected ? "border-rose-400 shadow-lg shadow-rose-500/20" : "border-white/15 group-hover:border-blue-400/70"
        }`}
      >
        {avatarSrc ? (
          <img
            src={avatarSrc}
            alt={person.name}
            decoding="async"
            className="w-full h-full object-cover"
          />
        ) : (
          <User className="w-10 h-10 text-[var(--text-muted)]" />
        )}
      </button>

      {/* Inline Editable Name */}
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitName();
          }}
          className="w-full flex items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setEditing(false);
              }
            }}
            placeholder="Enter name..."
            className="flex-1 min-w-0 bg-[var(--bg-panel)] border border-blue-500 rounded-md px-2 py-1 text-xs text-center outline-none"
          />
          <button
            type="submit"
            title="Save name"
            className="p-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white shrink-0"
          >
            <Check className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            title="Cancel"
            className="p-1 rounded-md bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] text-[var(--text-muted)] shrink-0"
          >
            <X className="w-3 h-3" />
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setEditing(true);
          }}
          title={person.isNamed ? `Rename ${person.name}` : "Click to name this person"}
          className={`w-full px-1.5 py-0.5 rounded-md flex items-center justify-center gap-1 text-xs transition hover:bg-[var(--bg-panel)] ${
            person.isNamed
              ? "font-semibold text-[var(--text-primary)]"
              : "font-medium text-blue-400"
          }`}
        >
          <span className="truncate">{person.isNamed ? person.name : "Add name..."}</span>
          <Pencil className="w-3 h-3 opacity-65 shrink-0" />
        </button>
      )}

      {/* Photo Count */}
      <div className="text-[10px] text-[var(--text-muted)] -mt-1">
        {photoCount.toLocaleString()} {photoCount === 1 ? "photo" : "photos"}
        {!person.isNamed && ` · ${person.name}`}
      </div>

      {/* Optional Merge Target Selector */}
      {merging && mergeTargets.length > 0 && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full pt-1.5 mt-0.5 border-t border-[var(--border-subtle)] space-y-1 text-[10px]"
        >
          <div className="text-[var(--text-muted)] font-medium text-center">Merge into:</div>
          <select
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) {
                onMergeInto(e.target.value);
                setMerging(false);
              }
            }}
            className="w-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded px-1.5 py-1 text-[11px] outline-none"
          >
            <option value="">Choose person...</option>
            {mergeTargets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.assetCount ?? t.assetIds.length})
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
};

export const PeopleFacesPanel: React.FC<PeopleFacesPanelProps> = ({
  people,
  allAssets,
  selectedPersonId,
  onSelectPerson,
  faceProgress,
  isFaceDetecting,
  peoplePhotosTotal,
  unscannedPeoplePhotos,
  onRunFaceDetection,
  onPauseFaceDetection,
  onResumeFaceDetection,
  onStopFaceDetection,
  onRenamePerson,
  onMergePeople,
}) => {
  const assetMap = React.useMemo(() => {
    const m = new Map<string, Asset>();
    for (const a of allAssets) {
      if (!a.isTrashed) m.set(a.id, a);
    }
    return m;
  }, [allAssets]);

  const isLoading = faceProgress.phase === "loading";
  const isPaused = faceProgress.phase === "paused";
  const isError = faceProgress.phase === "error";

  const scanPct =
    faceProgress.totalPeoplePhotos > 0
      ? Math.min(
          100,
          Math.round((faceProgress.scannedPeoplePhotos / faceProgress.totalPeoplePhotos) * 100)
        )
      : peoplePhotosTotal > 0
      ? Math.min(
          100,
          Math.round(((peoplePhotosTotal - unscannedPeoplePhotos) / peoplePhotosTotal) * 100)
        )
      : 0;

  return (
    <div className="p-4 rounded-2xl bg-[var(--bg-panel)] border border-rose-500/30 space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold flex items-center gap-2">
            <ScanFace className="w-4 h-4 text-rose-400" />
            People &amp; Detected Faces
            {people.length > 0 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300">
                {people.length} {people.length === 1 ? "person" : "people"}
              </span>
            )}
          </h3>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Click a person to view their photos in the Timeline, or add their name so you can search by name.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {isFaceDetecting ? (
            <>
              {isPaused ? (
                <button
                  type="button"
                  onClick={onResumeFaceDetection}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold flex items-center gap-1"
                >
                  <Play className="w-3.5 h-3.5" /> Resume
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onPauseFaceDetection}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium flex items-center gap-1"
                >
                  <Pause className="w-3.5 h-3.5 text-amber-400" /> Pause
                </button>
              )}
              <button
                type="button"
                onClick={onStopFaceDetection}
                className="px-2.5 py-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 border border-rose-500/40 text-rose-300 font-medium flex items-center gap-1"
              >
                <Square className="w-3 h-3 fill-current" /> Stop
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={peoplePhotosTotal === 0}
                onClick={() => onRunFaceDetection({ forceRescan: unscannedPeoplePhotos === 0 })}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 transition"
              >
                <ScanFace className="w-3.5 h-3.5" />
                {unscannedPeoplePhotos > 0
                  ? `Detect Faces (${unscannedPeoplePhotos.toLocaleString()} new)`
                  : "Detect Faces"}
              </button>
              {peoplePhotosTotal > 0 && unscannedPeoplePhotos > 0 && people.length > 0 && (
                <button
                  type="button"
                  onClick={() => onRunFaceDetection({ forceRescan: true })}
                  title="Re-scan all People photos for faces"
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] font-medium flex items-center gap-1"
                >
                  <RotateCw className="w-3.5 h-3.5" /> Re-scan
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Live Face Detection Status Bar */}
      {(isFaceDetecting || isError || (peoplePhotosTotal > 0 && unscannedPeoplePhotos > 0)) && (
        <div
          className={`px-3 py-2.5 rounded-xl border text-xs space-y-1.5 ${
            isError
              ? "bg-rose-500/10 border-rose-500/40"
              : isFaceDetecting
              ? "bg-rose-500/8 border-rose-500/35"
              : "bg-[var(--bg-elevated)]/65 border-[var(--border-subtle)]"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium min-w-0">
              {isError ? (
                <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : isFaceDetecting && !isPaused ? (
                <RefreshCw className="w-3.5 h-3.5 text-rose-400 animate-spin shrink-0" />
              ) : isPaused ? (
                <Pause className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span className="truncate">
                {isError
                  ? faceProgress.error || "Face detection paused"
                  : isPaused
                  ? "Face detection paused"
                  : isFaceDetecting
                  ? "Face detection in progress"
                  : `${peoplePhotosTotal - unscannedPeoplePhotos} of ${peoplePhotosTotal} People photos scanned`}
              </span>
            </span>

            {isFaceDetecting && !isLoading && faceProgress.totalPeoplePhotos > 0 && (
              <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                {faceProgress.scannedPeoplePhotos.toLocaleString()} / {faceProgress.totalPeoplePhotos.toLocaleString()}{" "}
                photos
              </span>
            )}
          </div>

          {(isFaceDetecting || (peoplePhotosTotal > 0 && unscannedPeoplePhotos > 0)) && (
            <div className="h-1.5 w-full rounded-full bg-[var(--bg-panel)] overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  isPaused
                    ? "bg-amber-500"
                    : "bg-gradient-to-r from-rose-500 to-pink-400"
                }`}
                style={{ width: `${isLoading ? 12 : Math.max(4, scanPct)}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* Detected People Face Avatars Grid */}
      {people.length === 0 ? (
        <div className="p-6 rounded-xl border border-dashed border-[var(--border-subtle)] text-center text-xs text-[var(--text-secondary)]">
          {peoplePhotosTotal === 0
            ? "No People photos detected yet. Run Subject Detection above first."
            : isFaceDetecting
            ? "Face detection in progress..."
            : 'Click "Detect Faces" above to find faces in your People photos.'}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
          {people.map((person) => {
            const coverAsset =
              (person.coverAssetId && assetMap.get(person.coverAssetId)) ||
              (person.assetIds[0] ? assetMap.get(person.assetIds[0]) : undefined) ||
              null;
            return (
              <PersonFaceCard
                key={person.id}
                person={person}
                allPeople={people}
                coverAsset={coverAsset}
                selected={selectedPersonId === person.id}
                onSelect={() => onSelectPerson(selectedPersonId === person.id ? null : person.id)}
                onRename={(name) => onRenamePerson(person.id, name)}
                onMergeInto={(targetId) => onMergePeople(person.id, targetId)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};
