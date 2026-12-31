# Picasso Photo Manager

**Picasso Photo Manager** is a fast, visually stunning, local-first desktop photo management application built with **Tauri v2 (Rust + React/TypeScript/Vite)** — targeting **Windows 10/11** natively first, with clean cross-platform portability to **macOS** and **Linux**.

## Implemented Capabilities (v1.20 Spec)

- **Native Windows 10/11 Desktop Core (Tauri v2):** SQLite WAL catalog (`rusqlite` bundled), OS-native recursive folder watching (`ReadDirectoryChangesW` on Windows, `FSEvents` on macOS, `inotify` on Linux), custom `media://` zero-copy local streaming protocol, and `--portable` mode.
- **Universal RAW & Media Viewing:** All-brand RAW support (`NEF`, `CR2`, `CR3`, `ARW`, `DNG`, `RAF`, `ORF`, `RW2`, etc.) with automatic embedded-JPEG preview fallback, plus JPEG/PNG/WebP/HEIC and hardware-accelerated video playback.
- **Chronological Timeline, Folder View & OpenStreetMap Map View:**
  - `Year -> Month -> Day` (newest-first groups, ascending intra-day capture order) with Year Picker, Google Photos-style right-edge Year Scroller, and "On This Day" Memories strip.
  - Clean Folder View (Left Sidebar + immediate child subfolder top strip with breadcrumbs).
  - Interactive **OpenStreetMap** Map View with clustered photo pins, plus an **OpenStreetMap Location Picker during Import** whenever scanned photos lack GPS geodata.
- **Color-Managed Lightbox Viewer & Quick Edits:** Adaptive themes (Neutral Dark Gray, True Black OLED, Light), frameless justified rows, click-and-hold 1:1 Loupe, AF focus-point & Rule-of-Thirds overlays, live histogram, Slideshow mode, and non-destructive Quick Edits (Rotate, Flip, Straighten, Exposure, Contrast, Auto-Tone).
- **High-Volume Workflows:** Continuous Shutter Burst Grouping (sibling `RAW/`+`JPEG/` aware + runaway-chain cap), Creative Culling (Favorites, Stars, Pick/Reject, Side-by-Side Compare, Manual & Smart Albums), Local People / Face Grouping, Lanczos-3 Resize/Export Presets, FastStone-style External Editor launch (`E`), Duplicate Detection, EXIF Date/Timezone Shifting, and Verified Selective Backup.
- **Zero In-Place Modification & Mandatory Deletion Approval:** Every deletion (manual, duplicates, or Low/Mid quality cleanup) requires explicit user approval via a preview modal and stages files safely in **In-App Trash / OS Recycle Bin** with one-click Restore.

## Building & Running Natively on Windows 10 / 11

### Prerequisites (Windows 10/11)
1. **Node.js 20+** (`https://nodejs.org`)
2. **Rust Toolchain** via `rustup-init.exe` (`https://rustup.rs`) with MSVC target (`x86_64-pc-windows-msvc`)
3. **Visual Studio Build Tools 2022** (with *Desktop development with C++* workload)
4. **WebView2 Runtime** (pre-installed on Windows 11 and updated Windows 10)

### Run Locally in Dev Mode
```powershell
npm install
npm run tauri:dev
```

### Build Windows 10/11 Native Installers (NSIS `.exe` & WiX `.msi`)
```powershell
npm run tauri:build:win
```
Installers are generated in `src-tauri/target/release/bundle/nsis/` and `src-tauri/target/release/bundle/msi/`.

### Portable Mode (External SSD / USB)
Place an empty `portable.flag` file next to `Picasso Photo Manager.exe` (or pass `--portable`) to store the SQLite catalog and derivative cache alongside the executable.
