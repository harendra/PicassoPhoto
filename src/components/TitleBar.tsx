import React, { useEffect, useState } from "react";
import { isTauriRuntime } from "../lib/api";

interface TitleBarProps {
  title?: string;
}

/**
 * Custom desktop window titlebar (44px tall — slightly larger than the default 31px OS bar)
 * that automatically matches the active Dark / Black / Light theme via CSS custom properties.
 */
export const TitleBar: React.FC<TitleBarProps> = ({ title = "Picasso Photo Manager" }) => {
  const isDesktop = isTauriRuntime();
  const [isMaximized, setIsMaximized] = useState<boolean>(true);
  const [isFocused, setIsFocused] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hasFocus() : true
  );

  useEffect(() => {
    const onFocus = () => setIsFocused(true);
    const onBlur = () => setIsFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    let unlistenResize: (() => void) | null = null;

    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        if (cancelled) return;
        const win = getCurrentWindow();
        try {
          const max = await win.isMaximized();
          if (!cancelled) setIsMaximized(max);
        } catch {
          // Ignore query error
        }
        try {
          const unlisten = await win.onResized(async () => {
            try {
              const max = await win.isMaximized();
              if (!cancelled) setIsMaximized(max);
            } catch {
              // Ignore
            }
          });
          if (cancelled) {
            unlisten();
          } else {
            unlistenResize = unlisten;
          }
        } catch {
          // Ignore listener error
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlistenResize?.();
    };
  }, [isDesktop]);

  const handleMinimize = async () => {
    if (!isDesktop) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {
      // Ignore
    }
  };

  const handleToggleMaximize = async () => {
    if (!isDesktop) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      await win.toggleMaximize();
      setIsMaximized(await win.isMaximized());
    } catch {
      // Ignore
    }
  };

  const handleClose = async () => {
    if (!isDesktop) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      // Ignore
    }
  };

  return (
    <div
      data-tauri-drag-region="deep"
      className="h-11 shrink-0 bg-[var(--bg-titlebar)] text-[var(--text-titlebar)] border-b border-[var(--border-titlebar)] flex items-center justify-between select-none transition-colors duration-150"
    >
      {/* Left: App Icon & Window Title (entire area is draggable & double-click maximizes) */}
      <div
        className={`flex items-center gap-2.5 pl-3.5 pr-4 min-w-0 transition-opacity duration-150 ${
          isFocused ? "opacity-100" : "opacity-65"
        }`}
      >
        <div className="w-6 h-6 rounded-md bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center font-bold text-white text-xs shadow-sm shrink-0">
          P
        </div>
        <span className="text-[13.5px] font-semibold tracking-tight truncate">{title}</span>
      </div>

      {/* Right: Native-Proportioned Window Controls */}
      {isDesktop && (
        <div
          data-tauri-drag-region="false"
          className={`flex items-center h-full shrink-0 transition-opacity duration-150 ${
            isFocused ? "opacity-100" : "opacity-70"
          }`}
        >
          <button
            type="button"
            onClick={handleMinimize}
            title="Minimize"
            aria-label="Minimize"
            className="w-12 h-full flex items-center justify-center text-[var(--text-titlebar-muted)] hover:bg-[var(--bg-titlebar-hover)] hover:text-[var(--text-titlebar)] transition-colors"
          >
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
              <line x1="0.5" y1="5.5" x2="10.5" y2="5.5" stroke="currentColor" strokeWidth="1.15" />
            </svg>
          </button>

          <button
            type="button"
            onClick={handleToggleMaximize}
            title={isMaximized ? "Restore Down" : "Maximize"}
            aria-label={isMaximized ? "Restore Down" : "Maximize"}
            className="w-12 h-full flex items-center justify-center text-[var(--text-titlebar-muted)] hover:bg-[var(--bg-titlebar-hover)] hover:text-[var(--text-titlebar)] transition-colors"
          >
            {isMaximized ? (
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
                <path
                  d="M3 2.5V1H10V8H8.5"
                  stroke="currentColor"
                  strokeWidth="1.1"
                  strokeLinejoin="miter"
                />
                <rect
                  x="1"
                  y="3"
                  width="7"
                  height="7"
                  stroke="currentColor"
                  strokeWidth="1.1"
                />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
                <rect
                  x="1"
                  y="1"
                  width="9"
                  height="9"
                  stroke="currentColor"
                  strokeWidth="1.15"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={handleClose}
            title="Close"
            aria-label="Close"
            className="w-12 h-full flex items-center justify-center text-[var(--text-titlebar-muted)] hover:bg-[#e81123] hover:text-white active:bg-[#c50f1f] transition-colors"
          >
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
              <line x1="1" y1="1" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2" />
              <line x1="10" y1="1" x2="1" y2="10" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
};
