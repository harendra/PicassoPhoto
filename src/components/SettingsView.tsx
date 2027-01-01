import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  CloudUpload,
  Database,
  ExternalLink,
  FolderOpen,
  HardDrive,
  KeyRound,
  LogOut,
  RefreshCw,
  RotateCcw,
  Settings,
  Upload,
  XCircle,
} from "lucide-react";
import {
  BackupTestResult,
  CloudBackupConfig,
  CloudBackupConfigUpdate,
  CloudBackupProvider,
  GoogleDriveMode,
  ScrollWheelMode,
  SetDataDirResult,
  StorageConfigInfo,
} from "../types";
import {
  backupProviderLabel,
  desktopApi,
  formatBytes,
  pickNativeFolder,
  pickNativeJsonFile,
} from "../lib/api";
import { CloudBackedUpIcon, GoogleDriveLogo, GooglePhotosLogo } from "./CloudBackupIcons";

interface SettingsViewProps {
  scrollWheelMode: ScrollWheelMode;
  selectedAssetIds: string[];
  storageConfig: StorageConfigInfo | null;
  cacheLimitGb: number;
  cloudBackupConfig: CloudBackupConfig;
  backedUpAssetCount: number;
  onUpdateCloudBackupConfig: (patch: CloudBackupConfigUpdate) => Promise<CloudBackupConfig | null>;
  onImportGoogleOAuthJson: (filePath: string) => Promise<CloudBackupConfig | null>;
  onStartGoogleOAuth: (provider: CloudBackupProvider) => Promise<CloudBackupConfig | null>;
  onCancelGoogleOAuth: () => Promise<void>;
  onDisconnectBackupProvider: (provider: CloudBackupProvider) => Promise<CloudBackupConfig | null>;
  onTestBackupConnection: (provider: CloudBackupProvider) => Promise<BackupTestResult | null>;
  onUpdateCacheLimit: (gb: number) => void;
  onBackupCatalog: () => void;
  onUpdateDataDir: (newDir: string | null, migrateExisting: boolean) => Promise<SetDataDirResult | null>;
  onRestartApp: () => void;
  onChangeScrollMode: (m: ScrollWheelMode) => void;
  onShiftSelectedDates: (offsetHours: number) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  scrollWheelMode,
  selectedAssetIds,
  storageConfig,
  cacheLimitGb,
  cloudBackupConfig,
  backedUpAssetCount,
  onUpdateCloudBackupConfig,
  onImportGoogleOAuthJson,
  onStartGoogleOAuth,
  onCancelGoogleOAuth,
  onDisconnectBackupProvider,
  onTestBackupConnection,
  onUpdateCacheLimit,
  onBackupCatalog,
  onUpdateDataDir,
  onRestartApp,
  onChangeScrollMode,
  onShiftSelectedDates,
}) => {
  // Library Data Folder state
  const [shiftHours, setShiftHours] = useState(0);
  const [targetDataDir, setTargetDataDir] = useState(
    storageConfig?.configuredDataDir || storageConfig?.activeDataDir || ""
  );
  const [migrateExisting, setMigrateExisting] = useState(true);
  const [isApplyingDir, setIsApplyingDir] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);

  // Cloud Backup state
  const [clientIdDraft, setClientIdDraft] = useState(cloudBackupConfig.googleClientId);
  const [clientSecretDraft, setClientSecretDraft] = useState("");
  const [driveFolderDraft, setDriveFolderDraft] = useState(cloudBackupConfig.driveFolderName);
  const [driveSyncDirDraft, setDriveSyncDirDraft] = useState(cloudBackupConfig.driveLocalSyncDir || "");
  const [photosAlbumDraft, setPhotosAlbumDraft] = useState(cloudBackupConfig.photosAlbumName);
  const [showCredentialsBox, setShowCredentialsBox] = useState(false);
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [connectingProvider, setConnectingProvider] = useState<CloudBackupProvider | null>(null);
  const [testingProvider, setTestingProvider] = useState<CloudBackupProvider | null>(null);
  const [savingBackup, setSavingBackup] = useState(false);
  const [backupBanner, setBackupBanner] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (storageConfig) {
      setTargetDataDir(storageConfig.configuredDataDir || storageConfig.activeDataDir);
    }
  }, [storageConfig?.activeDataDir, storageConfig?.configuredDataDir]);

  useEffect(() => {
    setClientIdDraft(cloudBackupConfig.googleClientId);
    setDriveFolderDraft(cloudBackupConfig.driveFolderName);
    setDriveSyncDirDraft(cloudBackupConfig.driveLocalSyncDir || "");
    setPhotosAlbumDraft(cloudBackupConfig.photosAlbumName);
  }, [cloudBackupConfig]);

  const currentConfigured = storageConfig?.configuredDataDir || storageConfig?.activeDataDir || "";
  const hasDirChanges = targetDataDir.trim().length > 0 && targetDataDir.trim() !== currentConfigured;

  const activeProviderReady =
    (cloudBackupConfig.activeProvider === "google_drive" && cloudBackupConfig.driveConnected) ||
    (cloudBackupConfig.activeProvider === "google_photos" && cloudBackupConfig.photosConnected);

  const handleSaveDataDir = async () => {
    if (!targetDataDir.trim() || isApplyingDir) return;
    setDirError(null);
    setIsApplyingDir(true);
    try {
      await onUpdateDataDir(targetDataDir.trim(), migrateExisting);
    } catch (e) {
      setDirError(String(e));
    } finally {
      setIsApplyingDir(false);
    }
  };

  const handleResetDataDir = async () => {
    if (isApplyingDir) return;
    setDirError(null);
    setIsApplyingDir(true);
    try {
      const res = await onUpdateDataDir(null, migrateExisting);
      if (res) {
        setTargetDataDir(res.config.configuredDataDir || res.config.defaultDataDir);
      }
    } catch (e) {
      setDirError(String(e));
    } finally {
      setIsApplyingDir(false);
    }
  };

  const handleSaveGoogleCredentials = async () => {
    setBackupBanner(null);
    setSavingBackup(true);
    try {
      const update: CloudBackupConfigUpdate = {
        googleClientId: clientIdDraft.trim(),
      };
      if (clientSecretDraft.trim()) {
        update.googleClientSecret = clientSecretDraft.trim();
      }
      await onUpdateCloudBackupConfig(update);
      setClientSecretDraft("");
      setBackupBanner({ kind: "ok", text: "Google OAuth credentials saved." });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setSavingBackup(false);
    }
  };

  const handleImportJson = async () => {
    setBackupBanner(null);
    const picked = await pickNativeJsonFile("Select Google OAuth Desktop Credentials JSON");
    if (!picked) return;
    setSavingBackup(true);
    try {
      const updated = await onImportGoogleOAuthJson(picked);
      if (updated) {
        setClientIdDraft(updated.googleClientId);
        setClientSecretDraft("");
        setBackupBanner({
          kind: "ok",
          text: "Imported Google OAuth credentials. You can now sign in to Google Drive or Google Photos.",
        });
      }
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setSavingBackup(false);
    }
  };

  const handleConnectOAuth = async (provider: CloudBackupProvider) => {
    setBackupBanner(null);
    const hasCustomClientId = Boolean(clientIdDraft.trim() || cloudBackupConfig.googleClientId.trim());
    if (!cloudBackupConfig.usingBundledOAuth && !hasCustomClientId) {
      setShowCredentialsBox(true);
      setShowSetupGuide(true);
      setBackupBanner({
        kind: "error",
        text: "Enter your Google OAuth Client ID (or click Import OAuth JSON...) below before signing in.",
      });
      return;
    }

    // Persist any unsaved custom Client ID / Secret draft before launching OAuth
    if (
      clientIdDraft.trim() !== cloudBackupConfig.googleClientId.trim() ||
      clientSecretDraft.trim().length > 0
    ) {
      try {
        await onUpdateCloudBackupConfig({
          googleClientId: clientIdDraft.trim(),
          ...(clientSecretDraft.trim() ? { googleClientSecret: clientSecretDraft.trim() } : {}),
        });
        setClientSecretDraft("");
      } catch (e) {
        setBackupBanner({ kind: "error", text: String(e) });
        return;
      }
    }

    setConnectingProvider(provider);
    try {
      const updated = await onStartGoogleOAuth(provider);
      if (updated) {
        const email =
          provider === "google_drive" ? updated.driveAccountEmail : updated.photosAccountEmail;
        setBackupBanner({
          kind: "ok",
          text: `${backupProviderLabel(provider)} connected${email ? ` as ${email}` : ""}!`,
        });
      }
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleResetToBuiltInOAuth = async () => {
    setBackupBanner(null);
    setSavingBackup(true);
    try {
      await onUpdateCloudBackupConfig({ googleClientId: "", googleClientSecret: "" });
      setClientIdDraft("");
      setClientSecretDraft("");
      setShowCredentialsBox(false);
      setBackupBanner({ kind: "ok", text: "Restored built-in Google Sign-In credentials." });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setSavingBackup(false);
    }
  };

  const handleSetDriveMode = async (mode: GoogleDriveMode) => {
    setBackupBanner(null);
    try {
      await onUpdateCloudBackupConfig({ driveMode: mode });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    }
  };

  const handleSaveDriveOptions = async () => {
    setBackupBanner(null);
    setSavingBackup(true);
    try {
      const update: CloudBackupConfigUpdate =
        cloudBackupConfig.driveMode === "desktop_folder"
          ? { driveLocalSyncDir: driveSyncDirDraft.trim() }
          : { driveFolderName: driveFolderDraft.trim() || "PicassoPhoto Backup" };
      await onUpdateCloudBackupConfig(update);
      setBackupBanner({ kind: "ok", text: "Google Drive backup destination updated." });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setSavingBackup(false);
    }
  };

  const handleBrowseDriveSyncDir = async () => {
    const picked = await pickNativeFolder("Select Google Drive Synced Backup Folder");
    if (!picked) return;
    setDriveSyncDirDraft(picked);
    setBackupBanner(null);
    setSavingBackup(true);
    try {
      await onUpdateCloudBackupConfig({
        driveMode: "desktop_folder",
        driveLocalSyncDir: picked,
      });
      setBackupBanner({
        kind: "ok",
        text: `Google Drive folder set to "${picked}".`,
      });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setSavingBackup(false);
    }
  };

  const handleSavePhotosOptions = async () => {
    setBackupBanner(null);
    setSavingBackup(true);
    try {
      await onUpdateCloudBackupConfig({ photosAlbumName: photosAlbumDraft.trim() });
      setBackupBanner({ kind: "ok", text: "Google Photos backup album updated." });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setSavingBackup(false);
    }
  };

  const handleSelectPreset = async (provider: CloudBackupProvider) => {
    setBackupBanner(null);
    try {
      await onUpdateCloudBackupConfig({ activeProvider: provider });
      setBackupBanner({
        kind: "ok",
        text: `${backupProviderLabel(provider)} is now your preset backup destination.`,
      });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    }
  };

  const handleTest = async (provider: CloudBackupProvider) => {
    setBackupBanner(null);
    setTestingProvider(provider);
    try {
      const res = await onTestBackupConnection(provider);
      if (res) {
        setBackupBanner({
          kind: res.ok ? "ok" : "error",
          text: res.storageSummary ? `${res.message} — ${res.storageSummary}` : res.message,
        });
      }
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    } finally {
      setTestingProvider(null);
    }
  };

  const handleDisconnect = async (provider: CloudBackupProvider) => {
    setBackupBanner(null);
    try {
      await onDisconnectBackupProvider(provider);
      setBackupBanner({
        kind: "ok",
        text: `Disconnected ${backupProviderLabel(provider)}.`,
      });
    } catch (e) {
      setBackupBanner({ kind: "error", text: String(e) });
    }
  };

  const driveFolderChanged =
    driveFolderDraft.trim() !== cloudBackupConfig.driveFolderName.trim() &&
    driveFolderDraft.trim().length > 0;
  const driveSyncDirChanged =
    driveSyncDirDraft.trim() !== (cloudBackupConfig.driveLocalSyncDir || "").trim();
  const photosAlbumChanged =
    photosAlbumDraft.trim() !== cloudBackupConfig.photosAlbumName.trim();

  return (
    <div className="p-6 overflow-y-auto h-full">
      <div className="max-w-4xl mx-auto space-y-6 pb-8">
        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold flex items-center gap-2">
              <Settings className="w-5 h-5 text-blue-400" /> Settings
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Configure online photo backup, library storage, viewer behavior, and tools.
            </p>
          </div>
          {backedUpAssetCount > 0 && (
            <div className="px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center gap-1.5">
              <CloudBackedUpIcon className="w-4 h-4" />
              {backedUpAssetCount.toLocaleString()} photo{backedUpAssetCount === 1 ? "" : "s"} backed up online
            </div>
          )}
        </div>

        {/* ================= SECTION 1: ONLINE PHOTO BACKUP (GOOGLE DRIVE / GOOGLE PHOTOS) ================= */}
        <section className="rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold flex items-center gap-2">
                <Cloud className="w-4 h-4 text-blue-400" />
                Online Photo Backup
              </h3>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Connect Google Drive or Google Photos, set your preset backup destination, and right-click any image to
                back it up with one click.
              </p>
            </div>

            {activeProviderReady && cloudBackupConfig.activeProvider ? (
              <div className="px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 shrink-0">
                <CloudBackedUpIcon className="w-4 h-4" />
                Preset: {backupProviderLabel(cloudBackupConfig.activeProvider)}
              </div>
            ) : (
              <div className="px-3 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)] text-xs shrink-0">
                No preset backup active
              </div>
            )}
          </div>

          {backupBanner && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                backupBanner.kind === "ok"
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                  : "bg-rose-500/10 border-rose-500/30 text-rose-200"
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                {backupBanner.kind === "ok" ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                <span className="break-words">{backupBanner.text}</span>
              </span>
              <button
                type="button"
                onClick={() => setBackupBanner(null)}
                className="text-[11px] opacity-70 hover:opacity-100 shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Two Provider Cards: Google Drive & Google Photos */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            {/* ---- GOOGLE DRIVE CARD ---- */}
            <div
              className={`rounded-xl p-4 border space-y-3.5 flex flex-col justify-between transition ${
                cloudBackupConfig.activeProvider === "google_drive"
                  ? "bg-blue-600/8 border-blue-500/55 ring-1 ring-blue-500/25"
                  : "bg-[var(--bg-elevated)] border-[var(--border-subtle)]"
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                      <GoogleDriveLogo className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="font-semibold text-sm flex items-center gap-1.5">
                        Google Drive
                        {cloudBackupConfig.driveConnected && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold">
                            Connected
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        {cloudBackupConfig.driveMode === "desktop_folder"
                          ? cloudBackupConfig.driveLocalSyncDir
                            ? "Synced folder configured"
                            : "Use Google Drive for Desktop folder"
                          : cloudBackupConfig.driveAccountEmail
                          ? cloudBackupConfig.driveAccountEmail
                          : "Direct cloud upload via Google Drive API"}
                      </div>
                    </div>
                  </div>

                  {cloudBackupConfig.activeProvider === "google_drive" ? (
                    <span className="px-2 py-1 rounded-lg bg-blue-600 text-white text-[10px] font-semibold shrink-0">
                      Preset Backup
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={!cloudBackupConfig.driveConnected}
                      onClick={() => handleSelectPreset("google_drive")}
                      title={
                        cloudBackupConfig.driveConnected
                          ? "Use Google Drive as preset backup destination"
                          : "Connect Google Drive first"
                      }
                      className="px-2 py-1 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] disabled:opacity-40 border border-[var(--border-subtle)] text-[10px] font-medium shrink-0"
                    >
                      Set as Preset
                    </button>
                  )}
                </div>

                {/* Google Drive Connection Mode Switcher */}
                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[11px]">
                  <button
                    type="button"
                    onClick={() => handleSetDriveMode("oauth_api")}
                    className={`py-1.5 px-2 rounded-md font-medium transition ${
                      cloudBackupConfig.driveMode === "oauth_api"
                        ? "bg-blue-600 text-white"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    Cloud API (OAuth)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetDriveMode("desktop_folder")}
                    className={`py-1.5 px-2 rounded-md font-medium transition ${
                      cloudBackupConfig.driveMode === "desktop_folder"
                        ? "bg-blue-600 text-white"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    Drive Desktop Folder
                  </button>
                </div>

                {cloudBackupConfig.driveMode === "oauth_api" ? (
                  <div className="space-y-2.5">
                    <div className="space-y-1">
                      <label className="text-[11px] text-[var(--text-secondary)] font-medium">
                        Google Drive Folder Name
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          value={driveFolderDraft}
                          onChange={(e) => setDriveFolderDraft(e.target.value)}
                          placeholder="PicassoPhoto Backup"
                          className="flex-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                        />
                        {driveFolderChanged && (
                          <button
                            type="button"
                            disabled={savingBackup}
                            onClick={handleSaveDriveOptions}
                            className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium shrink-0"
                          >
                            Save
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="text-[11px] text-[var(--text-secondary)] font-medium">
                      Local Google Drive Synced Folder (e.g. G:\My Drive\PicassoPhoto Backup)
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        value={driveSyncDirDraft}
                        onChange={(e) => setDriveSyncDirDraft(e.target.value)}
                        placeholder="Select your Google Drive folder..."
                        className="flex-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={handleBrowseDriveSyncDir}
                        className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium shrink-0"
                      >
                        Browse...
                      </button>
                      {driveSyncDirChanged && (
                        <button
                          type="button"
                          disabled={savingBackup}
                          onClick={handleSaveDriveOptions}
                          className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium shrink-0"
                        >
                          Save
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <label className="flex items-center gap-2 cursor-pointer text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={cloudBackupConfig.driveOrganizeByDate}
                    onChange={(e) => onUpdateCloudBackupConfig({ driveOrganizeByDate: e.target.checked })}
                    className="accent-blue-500"
                  />
                  <span>Organize backed-up photos into Year / Month folders (YYYY/MM)</span>
                </label>
              </div>

              {/* Google Drive Action Row */}
              <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2">
                {cloudBackupConfig.driveMode === "oauth_api" &&
                  (connectingProvider === "google_drive" ? (
                    <>
                      <span className="flex items-center gap-1.5 text-blue-300 font-medium">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Waiting for Google sign-in...
                      </span>
                      <button
                        type="button"
                        onClick={() => onCancelGoogleOAuth()}
                        className="ml-auto px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 text-[11px] font-medium"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={connectingProvider !== null}
                      onClick={() => handleConnectOAuth("google_drive")}
                      className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 transition ${
                        cloudBackupConfig.driveConnected
                          ? "bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
                          : "bg-blue-600 hover:bg-blue-500 text-white"
                      }`}
                    >
                      <CloudUpload className="w-3.5 h-3.5" />
                      {cloudBackupConfig.driveConnected ? "Reconnect" : "Sign in with Google"}
                    </button>
                  ))}

                {cloudBackupConfig.driveConnected && connectingProvider !== "google_drive" && (
                  <>
                    <button
                      type="button"
                      disabled={testingProvider !== null}
                      onClick={() => handleTest("google_drive")}
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium flex items-center gap-1"
                    >
                      {testingProvider === "google_drive" ? (
                        <RefreshCw className="w-3 h-3 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      )}
                      Test
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDisconnect("google_drive")}
                      className="ml-auto px-2.5 py-1.5 rounded-lg hover:bg-rose-600/15 text-rose-300 font-medium flex items-center gap-1"
                    >
                      <LogOut className="w-3 h-3" /> Disconnect
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* ---- GOOGLE PHOTOS CARD ---- */}
            <div
              className={`rounded-xl p-4 border space-y-3.5 flex flex-col justify-between transition ${
                cloudBackupConfig.activeProvider === "google_photos"
                  ? "bg-blue-600/8 border-blue-500/55 ring-1 ring-blue-500/25"
                  : "bg-[var(--bg-elevated)] border-[var(--border-subtle)]"
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                      <GooglePhotosLogo className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="font-semibold text-sm flex items-center gap-1.5">
                        Google Photos
                        {cloudBackupConfig.photosConnected && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold">
                            Connected
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        {cloudBackupConfig.photosAccountEmail
                          ? cloudBackupConfig.photosAccountEmail
                          : "Direct upload to your Google Photos Library"}
                      </div>
                    </div>
                  </div>

                  {cloudBackupConfig.activeProvider === "google_photos" ? (
                    <span className="px-2 py-1 rounded-lg bg-blue-600 text-white text-[10px] font-semibold shrink-0">
                      Preset Backup
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={!cloudBackupConfig.photosConnected}
                      onClick={() => handleSelectPreset("google_photos")}
                      title={
                        cloudBackupConfig.photosConnected
                          ? "Use Google Photos as preset backup destination"
                          : "Sign in to Google Photos first"
                      }
                      className="px-2 py-1 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] disabled:opacity-40 border border-[var(--border-subtle)] text-[10px] font-medium shrink-0"
                    >
                      Set as Preset
                    </button>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-secondary)] font-medium">
                    Destination Album Name (optional)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={photosAlbumDraft}
                      onChange={(e) => setPhotosAlbumDraft(e.target.value)}
                      placeholder="PicassoPhoto Backup (blank = main library)"
                      className="flex-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                    />
                    {photosAlbumChanged && (
                      <button
                        type="button"
                        disabled={savingBackup}
                        onClick={handleSavePhotosOptions}
                        className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium shrink-0"
                      >
                        Save
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  Uploads full-quality photos and videos directly into your Google Photos account. Leave the album name
                  blank to upload straight to your main photo stream.
                </p>
              </div>

              {/* Google Photos Action Row */}
              <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2">
                {connectingProvider === "google_photos" ? (
                  <>
                    <span className="flex items-center gap-1.5 text-blue-300 font-medium">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Waiting for Google sign-in...
                    </span>
                    <button
                      type="button"
                      onClick={() => onCancelGoogleOAuth()}
                      className="ml-auto px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 text-[11px] font-medium"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={connectingProvider !== null}
                    onClick={() => handleConnectOAuth("google_photos")}
                    className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 transition ${
                      cloudBackupConfig.photosConnected
                        ? "bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]"
                        : "bg-blue-600 hover:bg-blue-500 text-white"
                    }`}
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    {cloudBackupConfig.photosConnected ? "Reconnect" : "Sign in with Google"}
                  </button>
                )}

                {cloudBackupConfig.photosConnected && connectingProvider !== "google_photos" && (
                  <>
                    <button
                      type="button"
                      disabled={testingProvider !== null}
                      onClick={() => handleTest("google_photos")}
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium flex items-center gap-1"
                    >
                      {testingProvider === "google_photos" ? (
                        <RefreshCw className="w-3 h-3 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      )}
                      Test
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDisconnect("google_photos")}
                      className="ml-auto px-2.5 py-1.5 rounded-lg hover:bg-rose-600/15 text-rose-300 font-medium flex items-center gap-1"
                    >
                      <LogOut className="w-3 h-3" /> Disconnect
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Optional Advanced Override for Custom Google OAuth Credentials (Collapsed by default — 1-click Google Sign-In works out of the box) */}
          <div className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setShowCredentialsBox((v) => !v)}
              className="w-full px-4 py-2 flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)]/50 transition text-left"
            >
              <span className="flex items-center gap-2 font-medium text-[var(--text-secondary)]">
                {showCredentialsBox ? (
                  <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                )}
                <KeyRound className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                Advanced: Custom Google OAuth Credentials
              </span>
              {cloudBackupConfig.usingBundledOAuth ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-medium">
                  Built-in Google Sign-In Ready
                </span>
              ) : cloudBackupConfig.googleClientId.trim() ? (
                <span className="px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 text-[10px] font-medium">
                  Using Custom OAuth Client
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[10px] font-medium">
                  Add OAuth Client or .env.local
                </span>
              )}
            </button>

            {showCredentialsBox && (
              <div className="px-4 pb-4 pt-1 border-t border-[var(--border-subtle)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    Built-in Google Sign-In works automatically. Only set custom credentials below if you want to use
                    your own Google Cloud OAuth app.
                  </p>
                  <div className="flex items-center gap-2 shrink-0">
                    {!cloudBackupConfig.usingBundledOAuth && (
                      <button
                        type="button"
                        disabled={savingBackup}
                        onClick={handleResetToBuiltInOAuth}
                        className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> Use Built-in
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={savingBackup}
                      onClick={handleImportJson}
                      className="px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-semibold flex items-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5 text-blue-400" /> Import OAuth JSON...
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-secondary)] font-medium">
                      Google OAuth Client ID
                    </label>
                    <input
                      value={clientIdDraft}
                      onChange={(e) => setClientIdDraft(e.target.value)}
                      placeholder="1234567890-abc...apps.googleusercontent.com"
                      className="w-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-secondary)] font-medium">
                      Google OAuth Client Secret
                    </label>
                    <input
                      type="password"
                      value={clientSecretDraft}
                      onChange={(e) => setClientSecretDraft(e.target.value)}
                      placeholder={
                        cloudBackupConfig.hasClientSecret
                          ? "Saved securely — paste to replace"
                          : "GOCSPX-..."
                      }
                      className="w-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSetupGuide((v) => !v)}
                    className="text-[11px] text-blue-400 hover:underline flex items-center gap-1"
                  >
                    {showSetupGuide ? "Hide setup instructions" : "How do I get a Google OAuth Client ID?"}
                  </button>
                  <button
                    type="button"
                    disabled={
                      savingBackup ||
                      (clientIdDraft.trim() === cloudBackupConfig.googleClientId.trim() &&
                        clientSecretDraft.trim().length === 0)
                    }
                    onClick={handleSaveGoogleCredentials}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold"
                  >
                    Save Credentials
                  </button>
                </div>

                {showSetupGuide && (
                  <div className="p-3 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] space-y-1.5 leading-relaxed">
                    <div className="font-semibold text-[var(--text-primary)]">
                      Quick Setup (Google Cloud Console — Free Personal Account):
                    </div>
                    <ol className="list-decimal list-inside space-y-1">
                      <li>
                        Open{" "}
                        <button
                          type="button"
                          onClick={() =>
                            desktopApi.openBackupUrl("https://console.cloud.google.com/apis/credentials")
                          }
                          className="text-blue-400 hover:underline inline-flex items-center gap-0.5"
                        >
                          Google Cloud Console Credentials <ExternalLink className="w-3 h-3" />
                        </button>{" "}
                        and create or select a project.
                      </li>
                      <li>
                        In <strong>APIs &amp; Services → Library</strong>, enable <strong>Google Drive API</strong>{" "}
                        and/or <strong>Photos Library API</strong>.
                      </li>
                      <li>
                        In <strong>Credentials → Create Credentials → OAuth client ID</strong>, choose{" "}
                        <strong>Desktop app</strong> (add your Google email as a Test User under OAuth consent screen if
                        in Testing mode).
                      </li>
                      <li>
                        Download the JSON file and click <strong>Import OAuth JSON...</strong> above, then click{" "}
                        <strong>Sign in with Google</strong>.
                      </li>
                    </ol>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* ================= SECTION 2: LIBRARY DATA FOLDER ================= */}
        <section className="rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] p-5 space-y-3.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold flex items-center gap-2">
                <Database className="w-4 h-4 text-blue-400" />
                Library Data Folder
                {storageConfig?.isCustom && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/20 text-blue-300">
                    Custom
                  </span>
                )}
              </h3>
              <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                Stores your library index, cached thumbnails, settings, preview cache, and Trash.
              </p>
            </div>
            {storageConfig && (
              <button
                type="button"
                onClick={() => desktopApi.openFolderInExplorer(storageConfig.activeDataDir)}
                title="Open Folder in Explorer"
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] flex items-center gap-1.5 shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5 text-amber-400" /> Open Folder
              </button>
            )}
          </div>

          {storageConfig && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                Library Index: <strong className="text-[var(--text-primary)]">{formatBytes(storageConfig.catalogBytes)}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                Thumbnails: <strong className="text-[var(--text-primary)]">{formatBytes(storageConfig.thumbsBytes)}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                Preview Cache: <strong className="text-[var(--text-primary)]">{formatBytes(storageConfig.cacheBytes)}</strong>
              </span>
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex gap-2">
              <input
                value={targetDataDir}
                onChange={(e) => {
                  setTargetDataDir(e.target.value);
                  setDirError(null);
                }}
                placeholder="Choose folder..."
                disabled={isApplyingDir}
                className="flex-1 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={isApplyingDir}
                onClick={async () => {
                  const picked = await pickNativeFolder("Choose Library Data Folder");
                  if (picked) {
                    setTargetDataDir(picked);
                    setDirError(null);
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] font-medium shrink-0 disabled:opacity-50"
              >
                Browse...
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 cursor-pointer text-[11px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={migrateExisting}
                  disabled={isApplyingDir}
                  onChange={(e) => setMigrateExisting(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>Copy existing library data to the new folder</span>
              </label>

              <div className="flex items-center gap-2 ml-auto">
                {storageConfig?.isCustom && (
                  <button
                    type="button"
                    disabled={isApplyingDir}
                    onClick={handleResetDataDir}
                    className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] flex items-center gap-1 disabled:opacity-40"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset to Default
                  </button>
                )}
                <button
                  type="button"
                  disabled={!hasDirChanges || isApplyingDir}
                  onClick={handleSaveDataDir}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold text-[11px]"
                >
                  {isApplyingDir ? "Moving..." : "Save Location"}
                </button>
              </div>
            </div>
          </div>

          {dirError && (
            <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px]">
              {dirError}
            </div>
          )}

          {storageConfig?.restartRequired && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 flex items-center justify-between gap-3 text-[11px]">
              <div className="min-w-0">
                <div className="font-semibold">Restart required to switch to the new folder</div>
                <div className="font-mono text-[10px] text-amber-300/90 truncate">
                  Next launch: {storageConfig.configuredDataDir || storageConfig.defaultDataDir}
                </div>
              </div>
              <button
                type="button"
                onClick={onRestartApp}
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold shrink-0"
              >
                Restart Now
              </button>
            </div>
          )}
        </section>

        {/* ================= SECTION 3: CACHE & LOCAL LIBRARY BACKUP ================= */}
        <section className="rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-sm">Cache Size Limit</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Automatically clears older cached thumbnails and previews when the limit is reached.
              </div>
            </div>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={2}
                max={50}
                value={cacheLimitGb}
                onChange={(e) => onUpdateCacheLimit(Number(e.target.value))}
                className="w-36 accent-blue-500"
              />
              <span className="text-xs font-mono w-12 text-right font-semibold">{cacheLimitGb} GB</span>
            </div>
          </div>

          <div className="pt-3.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-sm">Backup Library Database</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Save a local backup copy of your library index, ratings, edits, and locations.
              </div>
            </div>
            <button
              type="button"
              onClick={onBackupCatalog}
              className="px-3 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs font-medium flex items-center gap-1.5 shrink-0"
            >
              <HardDrive className="w-3.5 h-3.5 text-blue-400" /> Backup Library
            </button>
          </div>
        </section>

        {/* ================= SECTION 4: VIEWER & PHOTO TOOLS ================= */}
        <section className="rounded-2xl bg-[var(--bg-panel)] border border-[var(--border-subtle)] p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-sm">Full-Screen Scroll Wheel</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Choose whether scrolling switches photos or zooms in full-screen view.
              </div>
            </div>
            <select
              value={scrollWheelMode}
              onChange={(e) => onChangeScrollMode(e.target.value as ScrollWheelMode)}
              className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-3 py-1.5 text-xs outline-none focus:border-blue-500"
            >
              <option value="navigate">Navigate Next / Prev</option>
              <option value="zoom">Zoom In / Out</option>
            </select>
          </div>

          <div className="pt-3.5 border-t border-[var(--border-subtle)] space-y-2.5">
            <div className="font-semibold text-sm flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-blue-400" /> Shift Photo Dates / Timezone
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="number"
                value={shiftHours}
                onChange={(e) => setShiftHours(Number(e.target.value))}
                className="w-24 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg px-2.5 py-1.5 outline-none focus:border-blue-500"
              />
              <span className="text-[var(--text-secondary)]">
                hours offset ({selectedAssetIds.length} photo{selectedAssetIds.length === 1 ? "" : "s"} selected)
              </span>
              <button
                type="button"
                disabled={selectedAssetIds.length === 0 || shiftHours === 0}
                onClick={() => onShiftSelectedDates(shiftHours)}
                className="ml-auto px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-semibold"
              >
                Apply Shift
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
