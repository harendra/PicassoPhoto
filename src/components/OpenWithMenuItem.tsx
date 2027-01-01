import React, { useState } from "react";
import { AppWindow, ChevronRight, ExternalLink, FolderSearch, X } from "lucide-react";
import { SavedExternalProgram } from "../types";

interface OpenWithMenuItemProps {
  programs: SavedExternalProgram[];
  menuX: number;
  menuWidth?: number;
  darkFullscreen?: boolean;
  onOpenWithProgram: (program: SavedExternalProgram) => void;
  onChooseProgram: () => void;
  onRemoveProgram: (programPath: string) => void;
}

export const OpenWithMenuItem: React.FC<OpenWithMenuItemProps> = ({
  programs,
  menuX,
  menuWidth = 224,
  darkFullscreen = false,
  onOpenWithProgram,
  onChooseProgram,
  onRemoveProgram,
}) => {
  const [open, setOpen] = useState(false);

  const submenuWidth = 232;
  const openLeft = typeof window !== "undefined" && menuX + menuWidth + submenuWidth + 12 > window.innerWidth;

  const hoverRowCls = darkFullscreen ? "hover:bg-white/10 text-zinc-100" : "hover:bg-[var(--bg-hover)]";
  const submenuPanelCls = darkFullscreen
    ? "bg-zinc-950/95 border-white/15 text-zinc-100"
    : "bg-[var(--bg-panel)]/98 border-[var(--border-subtle)] text-[var(--text-primary)]";
  const dividerCls = darkFullscreen ? "border-white/10" : "border-[var(--border-subtle)]";
  const mutedCls = darkFullscreen ? "text-zinc-400" : "text-[var(--text-muted)]";

  return (
    <div
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (programs.length === 0) {
            onChooseProgram();
          } else {
            setOpen((prev) => !prev);
          }
        }}
        className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 ${hoverRowCls}`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <ExternalLink className="w-3.5 h-3.5 shrink-0 text-sky-400" />
          <span className="truncate">Open With</span>
        </span>
        <ChevronRight className={`w-3.5 h-3.5 shrink-0 ${mutedCls}`} />
      </button>

      {open && (
        <div
          className={`absolute top-0 z-[130] ${
            openLeft ? "right-full pr-1" : "left-full pl-1"
          }`}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div
            className={`w-56 rounded-xl backdrop-blur-md border shadow-2xl py-1.5 text-xs select-none ${submenuPanelCls}`}
          >
            {programs.length > 0 && (
              <>
                <div className="max-h-60 overflow-y-auto">
                  {programs.map((prog) => (
                    <div
                      key={prog.path}
                      className={`group flex items-center justify-between gap-1 px-1.5 ${hoverRowCls}`}
                    >
                      <button
                        type="button"
                        title={prog.path}
                        onClick={() => onOpenWithProgram(prog)}
                        className="flex-1 min-w-0 px-1.5 py-1.5 text-left flex items-center gap-2"
                      >
                        <AppWindow className="w-3.5 h-3.5 shrink-0 text-blue-400" />
                        <span className="truncate">{prog.name}</span>
                      </button>
                      <button
                        type="button"
                        title={`Remove ${prog.name} from Open With`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveProgram(prog.path);
                        }}
                        className={`p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 transition hover:bg-rose-500/20 hover:text-rose-300 ${mutedCls}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
                <div className={`my-1 border-t ${dividerCls}`} />
              </>
            )}

            <button
              type="button"
              onClick={onChooseProgram}
              className={`w-full px-3 py-1.5 text-left flex items-center gap-2 ${hoverRowCls}`}
            >
              <FolderSearch className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
              <span>Choose Program...</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
