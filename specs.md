# Project Specifications & Change Log

## Change Log

### 2027-01-02 20:05:04 +09:00
- **Fixed Quality Detection Worker Session-Creation Failure & Rebuilt Windows Release Binaries**:
  - **Root Cause**: `Xenova/owlvit-base-patch32` (`onnx/model_quantized.onnx`) downloaded from Hugging Face up to 99%, then failed `InferenceSession.create` in `onnxruntime-web@1.31.1` on both WebGPU and WASM with `ERROR_CODE: 9, ERROR_MESSAGE: Could not find an implementation for Cast(13) node with name '/class_head/Cast'`, triggering `"Quality detection paused due to an unexpected error. Click Retry to continue."` in `useQualityDetection.ts`.
  - **Fix (`src/lib/qualityDetector.worker.ts`)**:
    - Switched `QUALITY_DETECTOR_MODEL_ID` to `"onnx-community/owlvit-base-patch32-ONNX"` (Transformers.js v4 ONNX export verified end-to-end on both WebGPU and WASM in Edge/WebView2).
    - Added `runOwlDetection` runtime fallback from `"webgpu"` to `"wasm"` if WebGPU inference throws after session initialization, plus graceful `try/catch` fallback in `evaluateAsset` so transient/offline detector errors fall back to subject sharpness instead of failing evaluation.
  - **Fix (`src/lib/useQualityDetection.ts`)**:
    - Tracked `owlReadyRef` separately from `modelReadyRef` so batches introducing `birds`/`animals` after an initial `people`/`landscape`-only run properly initialize OWL-ViT with download progress.
    - Logged worker errors to `console.error` and surfaced concise diagnostic text on unexpected errors.
  - Restored `src-tauri/gen/schemas/capabilities.json` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 25.87 MB (`27,131,392` bytes), SHA256: `50EDE7C531C0AD531448B31E990FDACDE09A082E14393559164D241F8AC64D8D`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 19.37 MB (`20,305,850` bytes), SHA256: `31E9273372A25A6B672785659EDB563E7F6F242C8E0D70E81FE1D268D11D38E9`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 20.72 MB (`21,729,280` bytes), SHA256: `A0B93C96B480E442586CF8C8A378DD767FB273D45FF421655BB9CF7915A9CE43`

### 2027-01-02 19:31:00 +09:00
- **Fixed Rust `E0597` Borrow-Drop Error & Rebuilt Windows Release Binaries (Commit `bdfb244` — "high to medium impact features added.")**:
  - Fixed `error[E0597]: conn does not live long enough` in `src-tauri/src/commands.rs:4763` by adding a trailing semicolon after `if let Ok(tx) = conn.transaction() { ... };` so the temporary `Result<Transaction<'_>, _>` drops before `conn`.
  - Rebuilt frontend (`tsc && vite build`, including `LibraryToolsModals.tsx` and `smartAlbums.ts`) and Rust Tauri backend + NSIS/MSI installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 25.87 MB (`27,131,392` bytes), SHA256: `004FD1B3F7B4218B706B218D072887E1BAF5596065111460484D124C32C9B830`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 19.36 MB (`20,304,573` bytes), SHA256: `367C85D7958254300093B3EB5EEFFE9E2D09A6E7A7F4889EAEEF942E8D6F34CE`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 20.72 MB (`21,729,280` bytes), SHA256: `1D6CA9E32C38BAF2DFC4B4BF83E27E9C01B80DA3F62A71455FCF9E19646A7365`

### 2027-01-02 14:37:30 +09:00
- **Rebuilt Windows Release Binaries (Commit `6602a8e` — "manual detection.")**:
  - Unlocked output binary paths (`picasso-photo-manager.exe` and `WebView2Loader.dll`), rebuilt frontend (`tsc && vite build`), and built Rust Tauri backend + NSIS/MSI installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 25.61 MB (`26,856,448` bytes), SHA256: `C2E49E23305AD0663271F84A70D0C4C2EB642961CF2C52C5B090E87813199E8C`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 19.28 MB (`20,221,652` bytes), SHA256: `E8CA0DB131F2E15B71405185CC8A6459FDF7E822E6230F86DE1AC297A93F1248`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 20.62 MB (`21,618,688` bytes), SHA256: `2FA486E16407F4C7A27016228D38DA986AC573D0BE5AF08C32590F1CA5823858`

### 2027-01-02 14:20:10 +09:00
- **Rebuilt Windows Release Binaries (Commit `f1bd128` — "quality detection.")**:
  - Unlocked output binary paths (`picasso-photo-manager.exe` and `WebView2Loader.dll`), rebuilt frontend (`tsc && vite build`, including `QualityOverviewPanel.tsx`, `qualityMetrics.ts`, and `qualityDetector.worker.ts`), and built Rust Tauri backend + NSIS/MSI installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 25.61 MB (`26,856,448` bytes), SHA256: `60A48AB3BDFE40C88582E76766F75B337C594BF7DF359B612B02D7F02AA1778E`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 19.29 MB (`20,222,689` bytes), SHA256: `1D2A5967A0B87249E18A5BC0BC29A3C11D392E19799FBA487BB0FD974EC3E910`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 20.62 MB (`21,618,688` bytes), SHA256: `8BBF17B73F871539D1E06A99BA99F199C4F825EDF67ADD8B112219CE8F080322`

### 2027-01-02 13:58:50 +09:00
- **Rebuilt Windows Release Binaries (Commit `de239fb` — "ML model for species detection.")**:
  - Unlocked output binary paths (`picasso-photo-manager.exe` and `WebView2Loader.dll`), rebuilt frontend (`tsc && vite build`, including `WildlifeSpeciesPanel.tsx`, `speciesTaxonomy.ts`, and `speciesClassifier.worker.ts`), and built Rust Tauri backend + NSIS/MSI installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 25.14 MB (`26,364,928` bytes), SHA256: `487AD13B0404544BD88C86B27B2B7C7CE92254A6F7AD20E3DFA651D5DA566568`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 18.83 MB (`19,746,365` bytes), SHA256: `45FACAFC9CDE9C2A8B12F5A821A8F4B05F6C262EDE0AE4CF8C5453268C5B18BE`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 20.16 MB (`21,143,552` bytes), SHA256: `645149DB06A051011B775786AB76FEA2793C7BB202C2A49A12B514FBF50645B8`

### 2027-01-02 13:37:15 +09:00
- **Rebuilt Windows Release Binaries (Commit `2d62083` — "Added human detection")**:
  - Installed newly added `@vladmandic/face-api` (`^1.7.15`) via `npm install --no-package-lock` to keep `package-lock.json` clean.
  - Rebuilt frontend (`tsc && vite build`, including `PeopleFacesPanel.tsx`, `TitleBar.tsx`, and `faceDetector.worker.ts`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 24.95 MB (`26,157,568` bytes), SHA256: `4174F3E509328F887CDFBDCFD437BB9A4E4FE0B9D5CF36EABFD94440604C5AF0`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 18.65 MB (`19,559,457` bytes), SHA256: `70F8F61E2E1638E99E140EF332A21476056CB114991F235056B58E8F24E54E78`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 19.98 MB (`20,951,040` bytes), SHA256: `61EEDC0EC38E7991A5E10758BCB3848611EBE411267CFF249D7D77BBDCCA659C`

### 2027-01-02 13:02:40 +09:00
- **Rebuilt Windows Release Binaries (Commit `9342af8` — "ML model for subject detection.")**:
  - Rebuilt frontend (`tsc && vite build`, including `SubjectsView.tsx`, `subjectClassifier.worker.ts`, and ONNX Runtime WASM SIMD bundle) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 17.05 MB (`17,883,136` bytes), SHA256: `74C481FDFBA848A0AECD4AFF877D48FBB0B89DAC5874D6437F4A8BA880B40863`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 10.71 MB (`11,228,128` bytes), SHA256: `87E83DAC339F5B607A81688B1DE1F7233A6D20163849AC76E4E3E37BDB184343`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 12.12 MB (`12,709,888` bytes), SHA256: `33C604EA8EE98A427B22FBAE27D65FEB727E6FF008A2B8292D35F9DBE94C5481`

### 2027-01-02 12:56:45 +09:00
- **Cleaned Git Working Tree, Pulled `origin/main` (`9342af8` — "ML model for subject detection."), and Installed New Dependencies**:
  - Discarded local Windows optional-dependency churn in `package-lock.json`, removed untracked `firebase-debug.log`, and fast-forwarded `main` (`b3d0905..9342af8`) while preserving `specs.md`.
  - Installed newly added `@huggingface/transformers` (`^4.4.0`) via `npm install --no-package-lock` so `package-lock.json` stays clean in Git.

### 2027-01-02 12:36:30 +09:00
- **Rebuilt Windows Release Binaries (Commit `b3d0905` — "analytics")**:
  - Unlocked output binary paths (`picasso-photo-manager.exe` and `WebView2Loader.dll`), rebuilt frontend (`tsc && vite build`, including `AnalyticsDashboard.tsx`), and built Rust Tauri backend + NSIS/MSI installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 11.98 MB (`12,559,360` bytes), SHA256: `E5BDFC8D52FD748E0C92A8596D07D83A58E0A8969CA30EF7E59025654E9F5AC6`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 5.60 MB (`5,868,879` bytes), SHA256: `CDCE0E36EF2B415E5A79B2F1F40AC168F487F1781858940A66431D88E7DC374C`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 7.05 MB (`7,397,376` bytes), SHA256: `F64DCEF2AB3CCFD3E9B9E22E7FF86BF63A24C86CCD203B98B839264C5978271C`

### 2027-01-01 21:27:40 +09:00
- **Rebuilt Windows Release Binaries (Commit `876395f` — "google loign")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`, including `build.rs` `.env.local` OAuth embedding).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 11.96 MB (`12,536,320` bytes), SHA256: `9A46699C66D8BA68F30B99E041DCF6170A552F96680E0EF749CB74F3827AE724`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 5.58 MB (`5,854,489` bytes), SHA256: `08A1DA1F4D25F0C6D57D942552F3B76D4D30A63CCE293E3792518078A753F132`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 7.04 MB (`7,380,992` bytes), SHA256: `278F55A97D96D6A524804C536DA3C0022E99CE8F65E32F1864227364A1A1BA3E`

### 2027-01-01 20:51:55 +09:00
- **Rebuilt Windows Release Binaries (Commit `2d9412e` — "online backup added.")**:
  - Rebuilt frontend (`tsc && vite build`, including `SettingsView.tsx` and `CloudBackupIcons.tsx`) and Rust Tauri backend + installers (`npm run tauri:build:win`, including `cloud_backup.rs`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 11.95 MB (`12,535,296` bytes), SHA256: `9013ED89A66F059C04F915DCDEA32F2AD3FB1DE9C42728D53B624C1FFA3BD740`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 5.58 MB (`5,852,958` bytes), SHA256: `F7C802227A26735979162E3B90F1280EDF9ED3D20FDCB11F7910C665B3B31D72`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 7.04 MB (`7,380,992` bytes), SHA256: `3C0B10CBFB217F488D23AF8813152E46FD1B3AFDF646E59A1C603331B9EDAD0A`

### 2027-01-01 19:30:40 +09:00
- **Camera Import Copy Benchmark (`F:\DCIM` Nikon Z 8 USB exFAT Card -> `D:\Photos3` WD 6 TB SATA HDD)**:
  - Tested 17 configurations across cold uncached `.NEF` slices, sustained physical disk flushes (`sync_data()`), and cached/fast transfers:
    - **Single-stream Native Win32 `CopyFileExW` (`1T`)** won overall: **55.83 MB/s (`53.24 MiB/s`)** under forced sustained HDD disk flushes (**+19.5%** faster than the `16x1MB` ring buffer at `46.71 MB/s` and **+15.8%** faster than `robocopy /MT:2` at `48.22 MB/s`), **78.36 MB/s (`74.73 MiB/s`)** on cold uncached SD reads (`99.6%` of the card's `79.06 MB/s` raw read ceiling), and **2,121.84 MB/s** on warm/NVMe cache (**3.7x** faster than the `16x1MB` ring buffer at `578.90 MB/s`).
  - Identified three application-level bottlenecks causing real-world throughput drops:
    1. **589 false-positive backward card seeks** on `F:\DCIM\105NCZ_8` (`276` size-collision groups across `2,050` Nikon Z 8 `.NEF` files due to padded/quantized RAW block sizes) triggered by `seen_card_first_path`.
    2. **Concurrent `LibraryWatcher` (`ReadDirectoryChangesW`) indexing on `D:` during active copy**, causing HDD head thrashing, RAW decoding, and SQLite lock contention while streaming writes.
    3. **Per-file `create_dir_all` / `exists()` NTFS stat syscalls and per-chunk mutex locking** during the copy loop.
- **Copy Engine & Halt/Resume Optimizations (`src-tauri/src/commands.rs`, `src-tauri/src/watcher.rs`, `src/lib/api.ts`, `src/components/ActionModals.tsx`)**:
  - Replaced user-space chunk copying with native Win32 `kernel32!CopyFileExW` (`os_copy_file_with_progress`) with lock-free atomic byte progress (`200 ms` UI throttle), automatic kernel timestamp preservation, and instant mid-file `PROGRESS_CANCEL` cleanup.
  - Added **Up-Front Pre-Flight Destination Resume & Duplicate Check** (executed *before* `copy_start` in `imports_start`, and reflected live in `imports_preview_source` / Camera Import modal):
    - Scans destination subfolders up front via `fs::read_dir` and skips already-copied files in `O(1)` (`size + mtime` within exFAT 3s window, with content-fingerprint fallback) before copying only the remaining files.
    - Detects truncated partial leftovers (`0 < dst_size < src_size` with matching 64 KB header) from force-stopped runs and cleanly replaces them in place without creating `_xxxxxx` duplicates, while still protecting genuinely different files via safe suffix renaming.
    - Runs post-copy library indexing whenever `final_copied > 0 || final_skipped > 0` so files copied before an earlier halt are also indexed on resume.
  - Replaced size-only library collision checks with `(canonical_stem_lower, file_size_bytes)` + fast content fingerprint (`load_library_dup_index`), eliminating all 589 spurious backward card seeks on brand-new camera RAWs.
  - Added RAII `WatcherPauseGuard` (`LibraryWatcher::pause_guard`) to suppress live `ReadDirectoryChangesW` per-file indexing while bulk import copy + batch scan is active.
- **Rebuilt Windows Release Binaries**:
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.54 MB (`11,052,544` bytes), SHA256: `185C23F471AF7D9CF65AAEF3DA8BFFC98B15235199D1714CCDDE415A0446F110`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.95 MB (`5,190,393` bytes), SHA256: `1AFC51197F334144F62BB6A283524936003725ACD3E5A938FF5FC350C8495A57`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.27 MB (`6,574,080` bytes), SHA256: `BF1198493F835AA071023ACA2C660D426CF7C7CC43840C9B8D6EA39BDB3AB41F`

### 2027-01-01 18:49:40 +09:00
- **Rebuilt Windows Release Binaries (Commit `f005dd7` — "Faster copy")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.55 MB (`11,063,808` bytes), SHA256: `6659E4E237543287E52671D603EE7B675582A14C19073B82EC21E1AB8FA73E84`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.95 MB (`5,192,215` bytes), SHA256: `DB421B8D623815326D001E31094EDFEC153E602F8344D3925E7C4F9BB460CCDC`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.28 MB (`6,582,272` bytes), SHA256: `CF527E7170F77BAE20A5BAFF0A81EF4BDE6E870EBEE7370F4A2E3C40190052BA`

### 2027-01-01 18:34:15 +09:00
- **Rebuilt Windows Release Binaries (Commit `74d4698` — "copy change")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.52 MB (`11,035,136` bytes), SHA256: `F457032934BCC0FAA661C777E534FFD0C01EC8B572E72FF0ACE76682722BF878`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.94 MB (`5,184,771` bytes), SHA256: `91C2D9088EC18460558FDCF6096E95599E3AFEBBFA1661DF3B18856371DC0C19`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.26 MB (`6,565,888` bytes), SHA256: `AA76006753821986C3BB787804EFF02B55A2ED9A76000391790B7FB14254BDCF`

### 2027-01-01 18:17:45 +09:00
- **Rebuilt Windows Release Binaries (Commit `dbd0c8d` — "Copy logic.")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.52 MB (`11,035,136` bytes), SHA256: `4DD5E090BAEA1A02DF0542A2F589E5A7D0129E5D0D48FC31089FCC23FE971886`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.94 MB (`5,183,921` bytes), SHA256: `7B122DF0E29E684C1FD90B02763DEF7CF3043CA697CDAE3EB70D7C87D75AD1F0`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.26 MB (`6,565,888` bytes), SHA256: `4CDCBF084E5BFF51AACE81F2E56E8EADDF1C364E4EE9A2C846ED5D19687A97E7`

### 2027-01-01 16:36:50 +09:00
- **Rebuilt Windows Release Binaries (Commit `9fffc05` — "some changes.")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.48 MB (`10,989,056` bytes), SHA256: `435923F6774909E601295368F06D20860E2EECC3527C64A3D2FD39C9136FF75E`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.93 MB (`5,172,358` bytes), SHA256: `C0D541863D20A1F06978FE4E8B49E69668284DCFBC4DCAF7876588C7C5CEADC3`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.25 MB (`6,549,504` bytes), SHA256: `EB6D1EDDD6BA86C2E35D1E4E2EB4C52568940F57D10291FCB6B479A490595B90`

### 2027-01-01 13:57:40 +09:00
- **Rebuilt Windows Release Binaries (Commit `d65a7a9` — "open with implementation.")**:
  - Rebuilt frontend (`tsc && vite build`, including `OpenWithMenuItem.tsx`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.43 MB (`10,935,296` bytes), SHA256: `1CA6C8BD17CFD1C9419AF9BB460238BCEC4078E0E425506BE8D1B57E095F3862`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.91 MB (`5,152,822` bytes), SHA256: `36862F6689317FFCF4DADAC7757F4D81509C7B908D4573B6C186542E4774504C`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.21 MB (`6,516,736` bytes), SHA256: `A2E8111571F7EF7C6FA60DED6D1FAFEC53AF88AD85A15FF059B73983B91858EC`

### 2027-01-01 13:43:50 +09:00
- **Rebuilt Windows Release Binaries (Commit `03a7900` — "fast raw viewer 1")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.42 MB (`10,922,496` bytes), SHA256: `4854D74A9D06FD843AD5D5270E669A03F29891B639FAABC0ED58C988C29D6F67`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.91 MB (`5,146,586` bytes), SHA256: `87446AEDFAB89BCDA54783546B93D5E81474D91D474467A3249B9FF857228CC9`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.21 MB (`6,508,544` bytes), SHA256: `269CA07D63CE6D95AA56675708DC2F8BA18613A54262136F9CCF6EF01F469A7F`

### 2027-01-01 12:32:00 +09:00
- **Rebuilt Windows Release Binaries (Commit `480c866` — "scrolling effect removed.")**:
  - Unlocked output binary paths (`picasso-photo-manager.exe` and `WebView2Loader.dll`), rebuilt frontend (`tsc && vite build`), and built Rust Tauri backend + NSIS/MSI installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.38 MB (`10,885,632` bytes), SHA256: `011A04668F3B1E2E067B276D032E0F7501FFFA368766BEE25743E6C9560B0683`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.90 MB (`5,133,566` bytes), SHA256: `3D8F6AB924F3F0BDA8B8A2A99CD10AFC2AB1DDFBD35CD7234221C81A69586C0F`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.20 MB (`6,496,256` bytes), SHA256: `BF002C0659AEC5984510465D14D461DF48C9130D15FD4AD5449C13595BCC2978`

### 2027-01-01 12:05:30 +09:00
- **Rebuilt Windows Release Binaries (Commit `d13f6d1` — "Some changes.")**:
  - Moved locked running binaries aside prior to build, restored `WebView2Loader.dll` into `target/release`, and built frontend (`tsc && vite build`), Rust Tauri backend, and NSIS/MSI installers.
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.38 MB (`10,885,120` bytes), SHA256: `357E53109B86DC3C8A4AB764E8212C35CD18224E799B50836F59B853EB2A79DD`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.89 MB (`5,131,821` bytes), SHA256: `6A54343BE8FB2290CF95CF17AE0F071F631B3555D46A15BB92B4058FBDC75A7D`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.20 MB (`6,496,256` bytes), SHA256: `4B3CE40E8F1DE7D513DF9D5A0477F0C15A7549711A87B5621568FEDB1B39BDB2`

### 2027-01-01 11:47:20 +09:00
- **Rebuilt Windows Release Binaries (Commit `0717357` — "UI changes.")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.38 MB (`10,882,560` bytes), SHA256: `CFF12240A7293F8D8E5DAB6992F69DD11E1CD57542BC66CD9834BF9076E37708`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.89 MB (`5,131,084` bytes), SHA256: `5BA701139812097AC23E57E29A7A47BCB00DF51C31C17CFF4600A88C88609A19`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.19 MB (`6,492,160` bytes), SHA256: `04792FA2201258ACA44A11575A122CDDB2178CBDF05ABD19009B81CCA6667AE4`

### 2027-01-01 11:20:45 +09:00
- **Rebuilt Windows Release Binaries (Commit `3723541` — "some bugfixes")**:
  - Moved running `picasso-photo-manager.exe` and `WebView2Loader.dll` aside prior to build to avoid Windows file-lock conflicts when `tauri.conf.json` triggered `build.rs`.
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.33 MB (`10,833,408` bytes), SHA256: `FA6D25DFA38B435571841C71BA0795E397C51ED791F15EE6A2EE94245F35472E`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.89 MB (`5,122,851` bytes), SHA256: `70A8D671288EFBCF77326E86426AF82C4A25CEC2904DC6C1EC4B334D5884CBA6`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.18 MB (`6,479,872` bytes), SHA256: `16FC151419284A7BF226AE4B9F241E2F166002AC533B76B576438514BDB03543`

### 2027-01-01 10:32:45 +09:00
- **Rebuilt Windows Release Binaries (Commit `cfdb8eb` — "some fixes.")**:
  - Moved running `picasso-photo-manager.exe` aside prior to build to avoid Windows file-lock conflicts.
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.28 MB (`10,783,232` bytes), SHA256: `2931682B8C83DA2C589E7A78AF2F1C2A8B40BA1007E95C7848249C838A0D6360`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.87 MB (`5,103,467` bytes), SHA256: `4994A4E8E491849F9A83AA851B08BBDA14C74838DB3A282B2A4543C0BF98088A`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.16 MB (`6,455,296` bytes), SHA256: `67C4D5BE5B97745E7372D98EE8E300B205F00E27C6D6CAAF8905DD910E3DD027`

### 2027-01-01 10:11:50 +09:00
- **Rebuilt Windows Release Binaries (Commit `0019ce0` — "videos.")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 10.28 MB (`10,781,184` bytes), SHA256: `5199150FD6FB37225EB8207A99BD1D6DA955E2EAC3A6D661CF57949BB6E32081`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.87 MB (`5,101,521` bytes), SHA256: `64926905DC65BDFAA2AAD0E13BAB2885946166D8152212E38F132DC3C239B21C`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 6.16 MB (`6,455,296` bytes), SHA256: `98C8307EDE5866DAD99489822B11C53228661157452C2AD01115ED18122BA91F`

### 2027-01-01 09:43:20 +09:00
- **Rebuilt Windows Release Binaries (Commit `c9a0171` — "fullscreen view.")**:
  - Rebuilt frontend (`tsc && vite build`, including `DuplicatesView.tsx`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 8.01 MB (`8,401,408` bytes), SHA256: `9355F457BDC7DB580C350A919B02FC5944C4B928593F322466EAACF8839DFCDC`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.51 MB (`4,733,186` bytes), SHA256: `26A0C3B509B214CD4A11B7314A51EECCC54A430D237F04B4799C4F65F50D400E`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.66 MB (`5,939,200` bytes), SHA256: `98C00841DB8603A29D8CA9E6A3836DDA3B931A7C6CC158B0A2E3E0AEEE9B7F52`

### 2027-01-01 09:21:40 +09:00
- **Rebuilt Windows Release Binaries (Commit `ef9be3a` — "some bugfixes.")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 8.01 MB (`8,398,336` bytes), SHA256: `949EDCBF5F348A9BEEC1737116C5A12F25B7D8FCBD234EE2E63E276938354142`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.51 MB (`4,729,794` bytes), SHA256: `1ED78596C8924E360C4B6DFE8260EF70A890E97A77A68F3A4CDF3AB5E7DE5C45`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.66 MB (`5,935,104` bytes), SHA256: `735428BE803AA19507D3C93CBE4EC66BA03A009BE2F403035F26A829D6067D73`

### 2027-01-01 08:53:30 +09:00
- **Rebuilt Windows Release Binaries (Commit `7b3cea9` — "thumbnail logic changed.")**:
  - Rebuilt frontend (`tsc && vite build`, including `folderTree.ts`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 8.00 MB (`8,393,728` bytes), SHA256: `2C0FB0E80C77FAA47E709D4C7D2F953B3511FB0248A0127C8E206F7CFE74A0CD`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.51 MB (`4,728,202` bytes), SHA256: `28E674922B57B852C7653EB8A9A4F4D39B79895D9FEE0290F8EB184C168AEE94`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.66 MB (`5,935,104` bytes), SHA256: `834E9E83DC9991326FC04E10A22B15103896608829974297770DE28E9EF09BA7`

### 2027-01-01 08:37:30 +09:00
- **Rebuilt Windows Release Binaries (Commit `b45e3c5` — "bugfixes")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 8.00 MB (`8,391,680` bytes), SHA256: `EDC35E959DC2AA8444DD13EF3B271AB3ABF002B90172196FF813A382AB8501C1`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.51 MB (`4,726,268` bytes), SHA256: `649B7F45799468274FDF5DF79B153FB8B339D757C963B4B3C865930D8501F854`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.66 MB (`5,931,008` bytes), SHA256: `A790F0F9ABD01806293E739867EAB097A4FCD5EBFFB5899EDEA18590BA60EDC2`

### 2027-01-01 01:21:55 +09:00
- **Rebuilt Windows Release Binaries (Commit `6c9dd91` — "optimazation.")**:
  - Rebuilt frontend (`tsc && vite build`, including `VirtualizedTimeline.tsx`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build to keep future `git pull` operations conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 7.95 MB (`8,340,480` bytes), SHA256: `EBBC47C80895D4D0F0C189EFAD1A62BC3D2A7F3388D195080539A73C578ED7C4`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.49 MB (`4,709,361` bytes), SHA256: `39133EAE3323E32AF21985B65CD6E1F30CC2CC174D17E0BC95BEB3F4C8D55DFE`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.64 MB (`5,910,528` bytes), SHA256: `9F2FB886A32A39F69A8993E661C925610937F5ABC7711CA213CCDA32404E19D4`

### 2027-01-01 01:14:00 +09:00
- **Rebuilt Windows Release Binaries (Commit `07ba9c0` — "unlock", including `081a538` — "thumbnail visible.")**:
  - Compiled newly added crate (`fast_image_resize v5.5.0`), rebuilt frontend (`tsc && vite build`), and rebuilt Rust Tauri backend + installers (`npm run tauri:build:win`).
  - Restored `src-tauri/gen/schemas/` to `HEAD` after build so future `git pull` operations remain conflict-free.
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 7.73 MB (`8,104,960` bytes), SHA256: `414960DDD48F32EAD7C45B7806F021E68DB53352956E528B912018F0A3A5DC87`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.44 MB (`4,660,183` bytes), SHA256: `8996A6F7C633AF674E841ABCB2AA4BD204C457A7454AFC6A3625D500E68EE885`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.52 MB (`5,791,744` bytes), SHA256: `5627985E0984839D6D182BCC506E18EC4983D8B06493926D72FDFD4B46C4EA4B`

### 2027-01-01 00:58:30 +09:00
- **Resolved Git Pull Merge Block & Fast-Forwarded `origin/main` (`081a538` — "thumbnail visible.")**:
  - Reset local build-generated changes in `src-tauri/gen/schemas/` (`capabilities.json`, `desktop-schema.json`, `windows-schema.json`) produced during `tauri build`.
  - Pulled `origin/main` cleanly (`8a7b623..081a538`).

### 2027-01-01 00:49:45 +09:00
- **Rebuilt Windows Release Binaries (Commit `8a7b623` — "fullscreen")**:
  - Moved running `picasso-photo-manager.exe` aside (`picasso-photo-manager.old.exe`) to prevent Windows file-lock conflicts during linking.
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 7.03 MB (`7,370,240` bytes), SHA256: `090AAE95DA9C7AEFDCD721509C32F22A8E4B3727F90B9E345DD1FA89FD873110`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.40 MB (`4,612,087` bytes), SHA256: `FCAE0B68B19212D702132F6461853446050FE4CF8C3D442A2E891F3204839C85`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.45 MB (`5,718,016` bytes), SHA256: `3B6AD53C658E834B8DF86FAF78D9E774AADE4CFA7B7C94CAC615C0381562DFAE`

### 2027-01-01 00:33:15 +09:00
- **Rebuilt Windows Release Binaries (Commit `097f5ec` — "scanning.")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 6.99 MB (`7,334,400` bytes), SHA256: `CF526287AC6FD8E4A3911970D16C12C2A271F06CC33064C43BEB6E95FFECD307`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.39 MB (`4,601,634` bytes), SHA256: `9FD081B3D50E805FBB574F84D99BA0588FA4EF4FC960670FCFA08A4F02B3FE10`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.44 MB (`5,701,632` bytes), SHA256: `A5228B7992120B2370B7F1763E7780CCBB0D639936D6F5E2B43C276E4FF2B007`

### 2027-01-01 00:21:30 +09:00
- **Rebuilt Windows Release Binaries (Commit `7490a25` — "non bloicking ui.")**:
  - Rebuilt frontend (`tsc && vite build`) and Rust Tauri backend + installers (`npm run tauri:build:win`).
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 6.99 MB (`7,328,768` bytes), SHA256: `6B49ECEA8FED2F1A41ED1DB9E277FAAE3E31F88765BDBA96C598718B1D38DF46`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.39 MB (`4,598,252` bytes), SHA256: `6F2F572C38406A0DAB60B6BFDB9519C2A7791E38DAAD9DA93CBD310E6F4E64B1`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.44 MB (`5,701,632` bytes), SHA256: `E921C4B15D521CC0C7372F317727ED54673AE519CC7C12D496370EBF74BEDADB`

### 2027-01-01 00:02:00 +09:00
- **Completed & Verified Windows Release Binaries**:
  - **Standalone Executable**: `src-tauri/target/release/picasso-photo-manager.exe` — 6.97 MB (`7,313,408` bytes), SHA256: `ED8F0DB4505EA0E16E3E0EE994DD6D673D7D626164DEC47ED8F9D931FC69DA6F`
  - **NSIS Installer (`.exe`)**: `src-tauri/target/release/bundle/nsis/Picasso Photo Manager_1.0.0_x64-setup.exe` — 4.38 MB (`4,591,969` bytes), SHA256: `CE4BD601A4CE38B9B8749A075A902887B4A17F1EAEC3F3F21150161B7C7CC21A`
  - **WiX Installer (`.msi`)**: `src-tauri/target/release/bundle/msi/Picasso Photo Manager_1.0.0_x64_en-US.msi` — 5.43 MB (`5,689,344` bytes), SHA256: `95226020202D3E3AF13E099CF1A76688501BD93D5B62638B8A907BB0CDF6264B`
  - Verified PE dependencies link solely against standard Windows system and UCRT DLLs (no external MinGW runtime DLLs required).

### 2026-12-31 23:53:00 +09:00
- **Environment & Toolchain Setup**: Installed Rust (`stable-x86_64-pc-windows-gnu`, `rustc 1.101.0`) and WinLibs MinGW-w64 (`GCC 16.2.0` UCRT POSIX SEH) in user space for native Windows desktop builds.
- **Configuration Update (`src-tauri/.cargo/config.toml`)**: Removed deprecated/Linux-only `ar = "x86_64-w64-mingw32-ar"` setting under `[target.x86_64-pc-windows-gnu]` so Cargo uses its built-in archiver cleanly on Windows WinLibs MinGW-w64 while keeping `linker = "x86_64-w64-mingw32-gcc"` compatible across Windows and Linux cross-builds.
- **Initiated Windows Release Build**: Started `npm run tauri:build:win` (`tauri build --bundles nsis,msi`) to produce the standalone Windows `.exe`, NSIS setup `.exe`, and WiX `.msi` installer.
