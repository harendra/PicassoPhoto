import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Asset,
  QualityClassificationItem,
  QualityDetectionProgress,
  SubjectCategory,
} from "../types";
import { desktopApi, getAssetMediaUrl, isTauriRuntime } from "./api";
import type { QualityEvaluationResult } from "./qualityMetrics";
import type {
  QualityWorkerInbound,
  QualityWorkerOutbound,
} from "./qualityDetector.worker";

const PASSIVE_SETTLE_MS = 3200;
const PASSIVE_DELAY_MS = 65;
const MANUAL_DELAY_MS = 8;
const DB_FLUSH_BATCH_SIZE = 5;

const INITIAL_PROGRESS: QualityDetectionProgress = {
  phase: "idle",
  mode: "passive",
  backend: null,
  downloadPercent: 0,
  totalPhotos: 0,
  scannedPhotos: 0,
  highCount: 0,
  mediumCount: 0,
  lowCount: 0,
  currentFile: "",
  currentTier: null,
  pausedReason: null,
  error: null,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function getLocalFaceModelBaseUrl(): string {
  try {
    return new URL("/face-models", window.location.origin).href;
  } catch {
    return "/face-models";
  }
}

async function decodeUrlToRgba(
  url: string
): Promise<{ buffer: ArrayBuffer; width: number; height: number } | null> {
  if (!url) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const maxEdge = 1280;
        const nw = img.naturalWidth || 640;
        const nh = img.naturalHeight || 480;
        const scale = Math.min(1, maxEdge / Math.max(1, nw, nh));
        const w = Math.max(1, Math.round(nw * scale));
        const h = Math.max(1, Math.round(nh * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h);
        resolve({ buffer: data.data.buffer, width: w, height: h });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export function useQualityDetection(opts: {
  assets: Asset[];
  /** Passive quality detection waits until initial Subject classification finishes so subject context is available */
  subjectClassificationComplete: boolean;
  /** Polite pause while other detection, scanning, importing, or full-screen viewing is active */
  isAppBusy: boolean;
  onApplyQuality: (items: QualityClassificationItem[]) => void;
  onResetLocalQualityScans?: () => void;
  onNotify?: (msg: string) => void;
}) {
  const {
    assets,
    subjectClassificationComplete,
    isAppBusy,
    onApplyQuality,
    onResetLocalQualityScans,
    onNotify,
  } = opts;

  const [progress, setProgress] = useState<QualityDetectionProgress>(INITIAL_PROGRESS);

  const assetsRef = useRef<Asset[]>(assets);
  assetsRef.current = assets;
  const isBusyRef = useRef<boolean>(isAppBusy);
  isBusyRef.current = isAppBusy;
  const onApplyRef = useRef(onApplyQuality);
  onApplyRef.current = onApplyQuality;
  const onResetRef = useRef(onResetLocalQualityScans);
  onResetRef.current = onResetLocalQualityScans;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const workerRef = useRef<Worker | null>(null);
  const pendingReqsRef = useRef<
    Map<
      string,
      {
        resolve: (ev: QualityEvaluationResult) => void;
        reject: (err: Error) => void;
      }
    >
  >(new Map());
  const readyResolveRef = useRef<(() => void) | null>(null);
  const readyRejectRef = useRef<((err: Error) => void) | null>(null);
  const modelReadyRef = useRef<boolean>(false);
  const owlReadyRef = useRef<boolean>(false);
  const pendingNeedOwlRef = useRef<boolean>(false);
  const backendRef = useRef<"webgpu" | "wasm" | null>(null);

  const runTokenRef = useRef<number>(0);
  const runningRef = useRef<boolean>(false);
  const modeRef = useRef<"passive" | "manual">("passive");
  const userPausedRef = useRef<boolean>(false);
  const userStoppedPassiveRef = useRef<boolean>(false);
  const passiveFailedOnceRef = useRef<boolean>(false);

  const ensureWorker = useCallback((): Worker => {
    if (workerRef.current) return workerRef.current;

    const worker = new Worker(new URL("./qualityDetector.worker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (event: MessageEvent<QualityWorkerOutbound>) => {
      const msg = event.data;
      if (msg.type === "model-progress") {
        setProgress((prev) => ({
          ...prev,
          phase: msg.phase,
          downloadPercent: msg.percent,
          error: null,
        }));
      } else if (msg.type === "ready") {
        modelReadyRef.current = true;
        if (pendingNeedOwlRef.current) {
          owlReadyRef.current = true;
        }
        backendRef.current = msg.backend;
        setProgress((prev) => ({
          ...prev,
          backend: msg.backend,
          downloadPercent: 100,
          phase: runningRef.current ? "running" : prev.phase,
        }));
        readyResolveRef.current?.();
        readyResolveRef.current = null;
        readyRejectRef.current = null;
      } else if (msg.type === "result") {
        const pending = pendingReqsRef.current.get(msg.requestId);
        if (pending) {
          pendingReqsRef.current.delete(msg.requestId);
          pending.resolve(msg.evaluation);
        }
      } else if (msg.type === "error") {
        if (msg.requestId) {
          const pending = pendingReqsRef.current.get(msg.requestId);
          if (pending) {
            pendingReqsRef.current.delete(msg.requestId);
            pending.reject(new Error(msg.message));
          }
        } else {
          readyRejectRef.current?.(new Error(msg.message));
          readyResolveRef.current = null;
          readyRejectRef.current = null;
        }
      }
    };

    worker.onerror = (ev) => {
      const err = new Error(ev.message || "Quality worker failed");
      readyRejectRef.current?.(err);
      readyResolveRef.current = null;
      readyRejectRef.current = null;
      for (const p of pendingReqsRef.current.values()) {
        p.reject(err);
      }
      pendingReqsRef.current.clear();
    };

    workerRef.current = worker;
    return worker;
  }, []);

  const ensureModelInitialized = useCallback(
    async (needObjectDetector: boolean) => {
      if (modelReadyRef.current && (!needObjectDetector || owlReadyRef.current)) return;
      const worker = ensureWorker();
      const faceModelBaseUrl = getLocalFaceModelBaseUrl();
      pendingNeedOwlRef.current = needObjectDetector;
      await new Promise<void>((resolve, reject) => {
        readyResolveRef.current = resolve;
        readyRejectRef.current = reject;
        const msg: QualityWorkerInbound = {
          type: "init",
          faceModelBaseUrl,
          needObjectDetector,
        };
        worker.postMessage(msg);
      });
    },
    [ensureWorker]
  );

  const evaluateAssetInWorker = useCallback(
    async (asset: Asset): Promise<QualityEvaluationResult | null> => {
      const worker = ensureWorker();
      const faceModelBaseUrl = getLocalFaceModelBaseUrl();

      let payload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
        | null = null;

      if (isTauriRuntime()) {
        const buf = await desktopApi.getQualityDetectionImage(asset.id);
        if (buf && buf.byteLength > 0) {
          payload = { kind: "jpeg", buffer: buf };
        }
      }

      if (!payload) {
        const url = getAssetMediaUrl(asset, "preview") || getAssetMediaUrl(asset, "thumb");
        const rgba = await decodeUrlToRgba(url);
        if (rgba) {
          payload = { kind: "rgba", ...rgba };
        }
      }

      if (!payload) return null;

      const requestId = `qual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise<QualityEvaluationResult>((resolve, reject) => {
        pendingReqsRef.current.set(requestId, { resolve, reject });
        const msg: QualityWorkerInbound = {
          type: "evaluate",
          requestId,
          subjectCategory: (asset.subjectCategory ?? null) as SubjectCategory | null,
          speciesFamily: asset.speciesFamily ?? null,
          faceModelBaseUrl,
          payload: payload!,
        };
        worker.postMessage(msg, [payload!.buffer]);
      });
    },
    [ensureWorker]
  );

  // Count subject-classified active photos eligible for eye/subject quality evaluation
  const qualityStats = useMemo(() => {
    let eligibleTotal = 0;
    let unscanned = 0;
    let high = 0;
    let medium = 0;
    let low = 0;

    for (const a of assets) {
      if (a.isTrashed || a.mediaType === "video") continue;
      if (a.qualityTier === "hi") high++;
      else if (a.qualityTier === "mid") medium++;
      else if (a.qualityTier === "low") low++;

      if (!a.subjectCategory) continue;
      eligibleTotal++;
      if (!a.qualityScanned && a.qualitySource !== "user") {
        unscanned++;
      }
    }
    return {
      eligibleTotal,
      unscanned,
      scanned: eligibleTotal - unscanned,
      high,
      medium,
      low,
    };
  }, [assets]);

  const startLoop = useCallback(
    async (mode: "passive" | "manual", forceRescan: boolean) => {
      if (runningRef.current && mode === "manual" && !forceRescan && modeRef.current === "passive") {
        modeRef.current = "manual";
        userPausedRef.current = false;
        setProgress((prev) => ({
          ...prev,
          mode: "manual",
          phase: modelReadyRef.current ? "running" : prev.phase,
          pausedReason: null,
        }));
        return;
      }

      if (forceRescan) {
        await desktopApi.resetQualityScans().catch(() => {});
        onResetRef.current?.();
      }

      // Evaluate EVERY individual photo (never collapse bursts — burst culling needs per-frame eye focus!)
      const eligible = assetsRef.current
        .filter((a) => !a.isTrashed && a.mediaType !== "video" && Boolean(a.subjectCategory))
        .sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : a.effectiveDate > b.effectiveDate ? -1 : 0));

      const targets = eligible.filter((a) => {
        if (a.qualitySource === "user") return false;
        if (forceRescan) return true;
        return !a.qualityScanned;
      });

      if (targets.length === 0) {
        if (mode === "manual") {
          onNotifyRef.current?.(
            eligible.length === 0
              ? "Run Subject Detection first so quality analysis knows each photo's subject."
              : "All photos have already been evaluated for focus quality."
          );
        }
        return;
      }

      const myToken = ++runTokenRef.current;
      runningRef.current = true;
      modeRef.current = mode;
      userPausedRef.current = false;
      if (mode === "manual") {
        userStoppedPassiveRef.current = false;
        passiveFailedOnceRef.current = false;
      }

      const baseScanned = eligible.length - targets.length;
      const needObjectDetector = targets.some(
        (a) => a.subjectCategory === "birds" || a.subjectCategory === "animals"
      );

      let scannedInRun = 0;
      let hiInRun = 0;
      let midInRun = 0;
      let lowInRun = 0;
      let pendingFlush: QualityClassificationItem[] = [];

      const flushPending = async () => {
        if (pendingFlush.length === 0) return;
        const batch = pendingFlush;
        pendingFlush = [];
        try {
          await desktopApi.saveQualityClassifications(batch);
        } catch {
          // Keep in-memory state updated even if DB is momentarily busy
        }
        onApplyRef.current(batch);
      };

      setProgress({
        phase: modelReadyRef.current ? "running" : "loading",
        mode,
        backend: backendRef.current,
        downloadPercent: modelReadyRef.current ? 100 : 0,
        totalPhotos: eligible.length,
        scannedPhotos: baseScanned,
        highCount: 0,
        mediumCount: 0,
        lowCount: 0,
        currentFile: targets[0]?.fileName || "",
        currentTier: null,
        pausedReason: null,
        error: null,
      });

      try {
        await ensureModelInitialized(needObjectDetector);
        if (runTokenRef.current !== myToken) return;

        setProgress((prev) => ({
          ...prev,
          phase: "running",
          backend: backendRef.current,
        }));

        for (const photo of targets) {
          if (runTokenRef.current !== myToken) {
            await flushPending();
            return;
          }

          while (
            runTokenRef.current === myToken &&
            (userPausedRef.current || (modeRef.current === "passive" && isBusyRef.current))
          ) {
            await flushPending();
            const reason = userPausedRef.current
              ? "Paused"
              : "Waiting while other activity completes";
            setProgress((prev) =>
              prev.phase === "paused" && prev.pausedReason === reason
                ? prev
                : { ...prev, phase: "paused", pausedReason: reason }
            );
            await sleep(400);
          }
          if (runTokenRef.current !== myToken) {
            await flushPending();
            return;
          }

          setProgress((prev) => ({
            ...prev,
            phase: "running",
            pausedReason: null,
            currentFile: photo.fileName,
          }));

          let evaluation: QualityEvaluationResult | null = null;
          try {
            evaluation = await evaluateAssetInWorker(photo);
          } catch {
            evaluation = null;
          }
          if (runTokenRef.current !== myToken) {
            await flushPending();
            return;
          }

          scannedInRun++;
          if (evaluation) {
            if (evaluation.tier === "hi") hiInRun++;
            else if (evaluation.tier === "mid") midInRun++;
            else lowInRun++;

            pendingFlush.push({
              assetId: photo.id,
              qualityTier: evaluation.tier,
              qualityScore: evaluation.qualityScore,
              eyeFocusScore: evaluation.eyeFocusScore,
              reason: evaluation.reason,
              source: "ai",
            });

            if (pendingFlush.length >= DB_FLUSH_BATCH_SIZE) {
              await flushPending();
            }
          }

          setProgress((prev) => ({
            ...prev,
            phase: "running",
            scannedPhotos: Math.min(eligible.length, baseScanned + scannedInRun),
            highCount: hiInRun,
            mediumCount: midInRun,
            lowCount: lowInRun,
            currentFile: photo.fileName,
            currentTier: evaluation?.tier ?? null,
          }));

          await sleep(modeRef.current === "passive" ? PASSIVE_DELAY_MS : MANUAL_DELAY_MS);
        }

        await flushPending();
        if (runTokenRef.current !== myToken) return;
        runningRef.current = false;

        setProgress((prev) => ({
          ...prev,
          phase: "completed",
          scannedPhotos: eligible.length,
          currentFile: "",
          pausedReason: null,
        }));

        if (modeRef.current === "manual") {
          onNotifyRef.current?.(
            `Quality detection complete: ${hiInRun} High, ${midInRun} Medium, ${lowInRun} Low.`
          );
        }
      } catch (err) {
        await flushPending();
        if (runTokenRef.current !== myToken) return;
        runningRef.current = false;
        if (modeRef.current === "passive") {
          passiveFailedOnceRef.current = true;
        }
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[QualityDetection] Worker error:", err);
        const friendly = /fetch|network|failed to load|offline|ERR_/i.test(msg)
          ? "Quality detection could not start. Check your internet connection and try again."
          : `Quality detection paused due to an unexpected error (${msg.slice(0, 140)}). Click Retry to continue.`;
        setProgress((prev) => ({
          ...prev,
          phase: "error",
          pausedReason: null,
          error: friendly,
        }));
        if (modeRef.current === "manual") {
          onNotifyRef.current?.(friendly);
        }
      }
    },
    [ensureModelInitialized, evaluateAssetInWorker]
  );

  // Passive background auto-start strictly after Subject classification finishes & app is idle
  useEffect(() => {
    if (
      !subjectClassificationComplete ||
      qualityStats.unscanned === 0 ||
      runningRef.current ||
      isAppBusy ||
      userStoppedPassiveRef.current ||
      passiveFailedOnceRef.current
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (
        !runningRef.current &&
        !isBusyRef.current &&
        !userStoppedPassiveRef.current &&
        !passiveFailedOnceRef.current
      ) {
        startLoop("passive", false);
      }
    }, PASSIVE_SETTLE_MS);

    return () => window.clearTimeout(timer);
  }, [subjectClassificationComplete, qualityStats.unscanned, isAppBusy, startLoop]);

  useEffect(() => {
    return () => {
      runTokenRef.current++;
      runningRef.current = false;
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  const runQualityDetection = useCallback(
    (options?: { forceRescan?: boolean }) => {
      const force = Boolean(options?.forceRescan);
      if (force && runningRef.current) {
        runTokenRef.current++;
        runningRef.current = false;
      }
      startLoop("manual", force);
    },
    [startLoop]
  );

  const pauseQualityDetection = useCallback(() => {
    if (!runningRef.current) return;
    userPausedRef.current = true;
    setProgress((prev) => ({ ...prev, phase: "paused", pausedReason: "Paused" }));
  }, []);

  const resumeQualityDetection = useCallback(() => {
    if (!runningRef.current) {
      startLoop("manual", false);
      return;
    }
    userPausedRef.current = false;
    setProgress((prev) => ({ ...prev, phase: "running", pausedReason: null }));
  }, [startLoop]);

  const stopQualityDetection = useCallback(() => {
    runTokenRef.current++;
    runningRef.current = false;
    userPausedRef.current = false;
    userStoppedPassiveRef.current = true;
    setProgress((prev) => ({
      ...prev,
      phase: "idle",
      pausedReason: null,
      currentFile: "",
    }));
  }, []);

  const isQualityDetecting =
    progress.phase === "downloading" ||
    progress.phase === "loading" ||
    progress.phase === "running" ||
    progress.phase === "paused";

  return {
    qualityProgress: progress,
    isQualityDetecting,
    qualityEligibleTotal: qualityStats.eligibleTotal,
    unscannedQualityPhotos: qualityStats.unscanned,
    qualityTierCounts: {
      hi: qualityStats.high,
      mid: qualityStats.medium,
      low: qualityStats.low,
    },
    runQualityDetection,
    pauseQualityDetection,
    resumeQualityDetection,
    stopQualityDetection,
  };
}
