import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FilePenLine,
  FileText,
  RefreshCw,
  Tag,
  X,
} from "lucide-react";
import type {
  Asset,
  BatchMetadataUpdateRequest,
  BatchRenameExecuteResult,
  BatchRenamePreviewItem,
} from "../types";
import { desktopApi, isTauriRuntime } from "../lib/api";
import { normalizeTagPath, renderRenameTemplateClient } from "../lib/smartAlbums";

/* ================= F21: BATCH METADATA EDITOR (XMP / IPTC) ================= */

export const BatchMetadataModal: React.FC<{
  assets: Asset[];
  allKnownTags: string[];
  onClose: () => void;
  onApply: (req: BatchMetadataUpdateRequest) => Promise<void>;
}> = ({ assets, allKnownTags, onClose, onApply }) => {
  const single = assets.length === 1 ? assets[0] : null;
  const [title, setTitle] = useState(single?.title || "");
  const [caption, setCaption] = useState(single?.aiCaption || "");
  const [creator, setCreator] = useState(single?.creator || "");
  const [copyright, setCopyright] = useState(single?.copyright || "");
  const [addTagsText, setAddTagsText] = useState("");
  const [removeTagsText, setRemoveTagsText] = useState("");
  const [writeXmp, setWriteXmp] = useState(true);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || assets.length === 0) return;
    setSaving(true);
    try {
      const parseTags = (raw: string) =>
        raw
          .split(",")
          .map(normalizeTagPath)
          .filter(Boolean);
      const req: BatchMetadataUpdateRequest = {
        assetIds: assets.map((a) => a.id),
        ...(single || title.trim() ? { title: title.trim() } : {}),
        ...(single || caption.trim() ? { caption: caption.trim() } : {}),
        ...(single || creator.trim() ? { creator: creator.trim() } : {}),
        ...(single || copyright.trim() ? { copyright: copyright.trim() } : {}),
        addTags: parseTags(addTagsText),
        removeTags: parseTags(removeTagsText),
        writeXmp,
      };
      await onApply(req);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <FileText className="w-4 h-4 text-blue-400" />
            Edit Metadata ({assets.length.toLocaleString()} {assets.length === 1 ? "photo" : "photos"})
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3 text-xs">
          {!single && (
            <p className="text-[11px] text-[var(--text-muted)]">
              Blank fields keep each photo&apos;s existing value.
            </p>
          )}

          <div className="space-y-1">
            <label className="text-[var(--text-secondary)] font-medium">Title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={single ? "Photo title" : "Leave blank to keep existing"}
              className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 outline-none focus:border-blue-500"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[var(--text-secondary)] font-medium">Caption / Description</label>
            <textarea
              rows={2}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder={single ? "Description" : "Leave blank to keep existing"}
              className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 outline-none focus:border-blue-500 resize-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Creator / Author</label>
              <input
                value={creator}
                onChange={(e) => setCreator(e.target.value)}
                placeholder="Photographer name"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Copyright</label>
              <input
                value={copyright}
                onChange={(e) => setCopyright(e.target.value)}
                placeholder="© 2027 Name"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium flex items-center gap-1">
                <Tag className="w-3 h-3" /> Add Tags (comma-separated)
              </label>
              <input
                list="batch-meta-tags"
                value={addTagsText}
                onChange={(e) => setAddTagsText(e.target.value)}
                placeholder="Wildlife > Birds, Travel"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Remove Tags</label>
              <input
                list="batch-meta-tags"
                value={removeTagsText}
                onChange={(e) => setRemoveTagsText(e.target.value)}
                placeholder="Optional tags to remove"
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 outline-none focus:border-blue-500"
              />
            </div>
            <datalist id="batch-meta-tags">
              {allKnownTags.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>

          <label className="flex items-center gap-2 pt-1 cursor-pointer text-[11px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={writeXmp}
              onChange={(e) => setWriteXmp(e.target.checked)}
              className="accent-blue-500"
            />
            <span>Write non-destructive .xmp sidecar files (originals are never modified)</span>
          </label>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex justify-end gap-2 text-xs">
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold"
          >
            {saving ? "Saving..." : "Save Metadata"}
          </button>
        </div>
      </form>
    </div>
  );
};

/* ================= F21: SMART BATCH FILE RENAMER ================= */

const RENAME_PRESETS = [
  { label: "Date + Seq", template: "{YYYY}-{MM}-{DD}_{Seq:0001}" },
  { label: "Date + Camera + Seq", template: "{YYYY}-{MM}-{DD}_{Camera}_{Seq:0001}" },
  { label: "Date + Species + Seq", template: "{YYYY}-{MM}-{DD}_{Species}_{Seq:0001}" },
  { label: "Date + Original", template: "{YYYY}{MM}{DD}_{Original}" },
];

export const BatchRenameModal: React.FC<{
  assets: Asset[];
  onClose: () => void;
  onRenamed: (result: BatchRenameExecuteResult) => void;
}> = ({ assets, onClose, onRenamed }) => {
  const [template, setTemplate] = useState("{YYYY}-{MM}-{DD}_{Camera}_{Seq:0001}");
  const [startSeq, setStartSeq] = useState(1);
  const [preview, setPreview] = useState<BatchRenamePreviewItem[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    const timer = window.setTimeout(async () => {
      if (isTauriRuntime()) {
        setLoadingPreview(true);
        try {
          const rows = await desktopApi.previewBatchRename(
            assets.map((a) => a.id),
            template,
            startSeq
          );
          if (!cancelled && rows) setPreview(rows);
        } catch (e) {
          if (!cancelled) setError(String(e));
        } finally {
          if (!cancelled) setLoadingPreview(false);
        }
      } else {
        const rows: BatchRenamePreviewItem[] = assets.map((a, idx) => {
          const newName = renderRenameTemplateClient(template, a, startSeq + idx);
          const dir = a.filePath.slice(0, Math.max(a.filePath.lastIndexOf("/"), a.filePath.lastIndexOf("\\")) + 1);
          return {
            assetId: a.id,
            oldPath: a.filePath,
            oldName: a.fileName,
            newName,
            newPath: `${dir}${newName}`,
            conflict: false,
          };
        });
        if (!cancelled) setPreview(rows);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [assets, template, startSeq]);

  const conflictCount = preview.filter((p) => p.conflict).length;
  const pairedCount = preview.filter((p) => Boolean(p.pairedOldPath)).length;
  const validCount = preview.filter((p) => !p.conflict && p.oldName !== p.newName).length;

  const handleExecute = async () => {
    if (running || validCount === 0) return;
    setRunning(true);
    setError(null);
    try {
      const res = await desktopApi.executeBatchRename(
        assets.map((a) => a.id),
        template,
        startSeq
      );
      if (res) {
        onRenamed(res);
        onClose();
      } else {
        onRenamed({
          batchId: `preview-${Date.now()}`,
          renamedCount: validCount,
          pairedRenamedCount: pairedCount,
          skippedCount: assets.length - validCount,
          errors: [],
        });
        onClose();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <FilePenLine className="w-4 h-4 text-blue-400" />
            Batch Rename ({assets.length.toLocaleString()} {assets.length === 1 ? "photo" : "photos"})
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3.5 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {RENAME_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setTemplate(p.template)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] transition ${
                  template === p.template
                    ? "bg-blue-600/20 border-blue-500/60 text-blue-300 font-medium"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div className="sm:col-span-3 space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Template</label>
              <input
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[var(--text-secondary)] font-medium">Start #</label>
              <input
                type="number"
                min={0}
                value={startSeq}
                onChange={(e) => setStartSeq(Math.max(0, Number(e.target.value) || 0))}
                className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1 text-[10px] text-[var(--text-muted)]">
            {[
              "{YYYY}",
              "{MM}",
              "{DD}",
              "{Camera}",
              "{Lens}",
              "{Species}",
              "{Subject}",
              "{Original}",
              "{Seq:0001}",
            ].map((tok) => (
              <button
                key={tok}
                type="button"
                onClick={() => setTemplate((t) => `${t}${t && !t.endsWith("_") ? "_" : ""}${tok}`)}
                className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-mono"
              >
                {tok}
              </button>
            ))}
          </div>

          {/* Live Preview Table */}
          <div className="rounded-xl border border-[var(--border-subtle)] overflow-hidden">
            <div className="px-3 py-1.5 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span>Preview</span>
              <span className="flex items-center gap-2">
                {loadingPreview && <RefreshCw className="w-3 h-3 animate-spin text-blue-400" />}
                {pairedCount > 0 && <span className="text-emerald-400">{pairedCount} RAW+JPEG pair(s) synced</span>}
                {conflictCount > 0 && <span className="text-amber-400">{conflictCount} conflict(s)</span>}
              </span>
            </div>
            <div className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)] text-[11px]">
              {preview.slice(0, 80).map((row) => (
                <div key={row.assetId} className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-[var(--text-muted)] font-mono max-w-[42%]">{row.oldName}</span>
                  <span className="text-[var(--text-muted)] shrink-0">→</span>
                  <span
                    className={`truncate font-mono flex-1 text-right ${
                      row.conflict ? "text-amber-400" : "text-[var(--text-primary)]"
                    }`}
                    title={row.reason || row.newName}
                  >
                    {row.newName}
                  </span>
                  {row.conflict ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400/70 shrink-0" />
                  )}
                </div>
              ))}
              {preview.length > 80 && (
                <div className="px-3 py-1.5 text-center text-[10px] text-[var(--text-muted)]">
                  + {(preview.length - 80).toLocaleString()} more
                </div>
              )}
            </div>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px]">
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs">
          <span className="text-[11px] text-[var(--text-muted)]">Supports 1-click Undo after renaming.</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">
              Cancel
            </button>
            <button
              type="button"
              disabled={running || validCount === 0}
              onClick={handleExecute}
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold"
            >
              {running ? "Renaming..." : `Rename ${validCount.toLocaleString()} Photo${validCount === 1 ? "" : "s"}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
