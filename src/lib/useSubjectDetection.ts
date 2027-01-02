import { useCallback, useEffect, useRef, useState } from "react";
import {
  Asset,
  SubjectCategory,
  SubjectClassificationItem,
  SubjectDetectionProgress,
} from "../types";
import { desktopApi, getAssetMediaUrl, isTauriRuntime } from "./api";
import { buildSubjectBurstPlan } from "./subjectBurstSampler";
import type { WorkerInboundMessage, WorkerOutboundMessage } from "./subjectClassifier.worker";

const MODEL_ID = "Xenova/clip-vit-base-patch32";
const PASSIVE_SETTLE_MS = 3200;
const PASSIVE_BURST_DELAY_MS = 45;
const MANUAL_BURST_DELAY_MS = 4;

const INITIAL_PROGRESS: SubjectDetectionProgress = {
  phase: "idle",
  mode: "passive",
  backend: null,
  modelId: MODEL_ID,
  downloadPercent: 0,
  downloadFile: "",
  totalImages: 0,
  classifiedImages: 0,
  totalBursts: 0,
  processedBursts: 0,
  burstSavingsCount: 0,
  currentFile: "",
  currentCategory: null,
  pausedReason: null,
  error: null,
  startedAt: null,
  completedAt: null,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** Decode a browser preview URL (or fallback image URL) into raw 256px RGBA bytes for the ML worker. */
async function decodePreviewUrlToRgba(
  url: string
): Promise<{ buffer: ArrayBuffer; width: number; height: number } | null> {
  if (!url) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const maxSide = 256;
        const nw = img.naturalWidth || 256;
        const nh = img.naturalHeight || 256;
        const scale = Math.min(1, maxSide / Math.max(1, nw, nh));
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
        const imageData = ctx.getImageData(0, 0, w, h);
        resolve({ buffer: imageData.data.buffer, width: w, height: h });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export function useSubjectDetection(opts: {
  assets: Asset[];
  /** When true (e.g. full-screen viewing, scanning, or copying), passive mode politely pauses. */
  isAppBusy: boolean;
  onApplyClassifications: (items: SubjectClassificationItem[]) => void;
  onNotify?: (msg: string) => void;
}) {
  const { assets, isAppBusy, onApplyClassifications, onNotify } = opts;

  const [progress, setProgress] = useState<SubjectDetectionProgress>(INITIAL_PROGRESS);

  const assetsRef = useRef<Asset[]>(assets);
  assetsRef.current = assets;
  const isBusyRef = useRef<boolean>(isAppBusy);
  isBusyRef.current = isAppBusy;
  const onApplyRef = useRef(onApplyClassifications);
  onApplyRef.current = onApplyClassifications;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const workerRef = useRef<Worker | null>(null);
  const pendingWorkerReqsRef = useRef<
    Map<
      string,
      {
        resolve: (res: { category: SubjectCategory; confidence: number }) => void;
        reject: (err: Error) => void;
      }
    >
  >(new Map());
  const readyResolveRef = useRef<(() => void) | null>(null);
  const readyRejectRef = useRef<((err: Error) => void) | null>(null);
  const modelReadyRef = useRef<boolean>(false);
  const backendRef = useRef<"webgpu" | "wasm" | null>(null);

  const runTokenRef = useRef<number>(0);
  const runningRef = useRef<boolean>(false);
  const modeRef = useRef<"passive" | "manual">("passive");
  const userPausedRef = useRef<boolean>(false);
  const userStoppedPassiveRef = useRef<boolean>(false);
  const passiveFailedOnceRef = useRef<boolean>(false);

  const ensureWorker = useCallback((): Worker => {
    if (workerRef.current) return workerRef.current;

    const worker = new Worker(new URL("./subjectClassifier.worker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
      const msg = event.data;
      if (msg.type === "model-progress") {
        setProgress((prev) => ({
          ...prev,
          phase: msg.phase,
          downloadPercent: msg.percent,
          downloadFile: msg.file,
          error: null,
        }));
      } else if (msg.type === "ready") {
        modelReadyRef.current = true;
        backendRef.current = msg.backend;
        setProgress((prev) => ({
          ...prev,
          backend: msg.backend,
          downloadPercent: 100,
          downloadFile: "",
          phase: runningRef.current ? "running" : prev.phase,
        }));
        readyResolveRef.current?.();
        readyResolveRef.current = null;
        readyRejectRef.current = null;
      } else if (msg.type === "result") {
        const pending = pendingWorkerReqsRef.current.get(msg.requestId);
        if (pending) {
          pendingWorkerReqsRef.current.delete(msg.requestId);
          pending.resolve({ category: msg.category, confidence: msg.confidence });
        }
      } else if (msg.type === "error") {
        if (msg.requestId) {
          const pending = pendingWorkerReqsRef.current.get(msg.requestId);
          if (pending) {
            pendingWorkerReqsRef.current.delete(msg.requestId);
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
      const err = new Error(ev.message || "ML worker crashed");
      readyRejectRef.current?.(err);
      readyResolveRef.current = null;
      readyRejectRef.current = null;
      for (const p of pendingWorkerReqsRef.current.values()) {
        p.reject(err);
      }
      pendingWorkerReqsRef.current.clear();
    };

    workerRef.current = worker;
    return worker;
  }, []);

  const ensureModelInitialized = useCallback(async (): Promise<void> => {
    if (modelReadyRef.current) return;
    const worker = ensureWorker();
    await new Promise<void>((resolve, reject) => {
      readyResolveRef.current = resolve;
      readyRejectRef.current = reject;
      const msg: WorkerInboundMessage = { type: "init" };
      worker.postMessage(msg);
    });
  }, [ensureWorker]);

  const classifyAssetInWorker = useCallback(
    async (asset: Asset): Promise<{ category: SubjectCategory; confidence: number } | null> => {
      const worker = ensureWorker();
      let msgPayload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
        | null = null;

      if (isTauriRuntime()) {
        const jpegBuf = await desktopApi.getSubjectSampleThumb(asset.id);
        if (jpegBuf && jpegBuf.byteLength > 0) {
          msgPayload = { kind: "jpeg", buffer: jpegBuf };
        }
      }

      if (!msgPayload) {
        const url = getAssetMediaUrl(asset, "thumb");
        const rgba = await decodePreviewUrlToRgba(url);
        if (rgba) {
          msgPayload = { kind: "rgba", ...rgba };
        }
      }

      if (!msgPayload) return null;

      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise((resolve, reject) => {
        pendingWorkerReqsRef.current.set(requestId, { resolve, reject });
        const msg: WorkerInboundMessage = {
          type: "classify",
          requestId,
          payload: msgPayload!,
        };
        worker.postMessage(msg, [msgPayload!.buffer]);
      });
    },
    [ensureWorker]
  );

  const startLoop = useCallback(
    async (mode: "passive" | "manual", forceReanalyze: boolean) => {
      // If passive is already running and user clicks Run Detection (non-force), upgrade seamlessly to full-speed manual
      if (runningRef.current && mode === "manual" && !forceReanalyze && modeRef.current === "passive") {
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

      const plan = buildSubjectBurstPlan(assetsRef.current, {
        forceReanalyze,
        preserveUserOverrides: true,
      });

      if (plan.jobs.length === 0) {
        if (mode === "manual") {
          setProgress((prev) => ({
            ...prev,
            phase: "completed",
            mode: "manual",
            totalImages: plan.totalActiveImages,
            classifiedImages: plan.alreadyClassifiedImages,
            totalBursts: 0,
            processedBursts: 0,
            burstSavingsCount: 0,
            currentFile: "",
            pausedReason: null,
            error: null,
            completedAt: Date.now(),
          }));
          onNotifyRef.current?.("All photos are already classified into subjects.");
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

      const baseClassified = forceReanalyze ? plan.totalActiveImages - plan.pendingImages : plan.alreadyClassifiedImages;

      setProgress({
        phase: modelReadyRef.current ? "running" : "loading",
        mode,
        backend: backendRef.current,
        modelId: MODEL_ID,
        downloadPercent: modelReadyRef.current ? 100 : 0,
        downloadFile: modelReadyRef.current ? "" : "Preparing CLIP ViT-B/32...",
        totalImages: plan.totalActiveImages,
        classifiedImages: baseClassified,
        totalBursts: plan.jobs.length,
        processedBursts: 0,
        burstSavingsCount: plan.burstSavingsCount,
        currentFile: plan.jobs[0]?.sampleAsset.fileName || "",
        currentCategory: null,
        pausedReason: null,
        error: null,
        startedAt: Date.now(),
        completedAt: null,
      });

      let newlyClassified = 0;
      let processedBursts = 0;

      try {
        // Initialize CLIP model once before processing bursts (unless all jobs are pure burst inheritance)
        if (plan.mlSampleCount > 0) {
          await ensureModelInitialized();
        }
        if (runTokenRef.current !== myToken) return;

        setProgress((prev) => ({
          ...prev,
          phase: "running",
          backend: backendRef.current,
        }));

        for (const job of plan.jobs) {
          if (runTokenRef.current !== myToken) return;

          // Respect manual pause OR polite passive pause while user is viewing full-screen / scanning / copying
          while (
            runTokenRef.current === myToken &&
            (userPausedRef.current || (modeRef.current === "passive" && isBusyRef.current))
          ) {
            const reason = userPausedRef.current
              ? "Paused by user"
              : "Paused while browsing full-screen or scanning";
            setProgress((prev) =>
              prev.phase === "paused" && prev.pausedReason === reason
                ? prev
                : { ...prev, phase: "paused", pausedReason: reason }
            );
            await sleep(350);
          }
          if (runTokenRef.current !== myToken) return;

          setProgress((prev) => ({
            ...prev,
            phase: "running",
            pausedReason: null,
            currentFile: job.sampleAsset.fileName,
          }));

          let prediction: { category: SubjectCategory; confidence: number } | null = null;
          if (job.inherited) {
            prediction = job.inherited;
          } else {
            try {
              prediction = await classifyAssetInWorker(job.sampleAsset);
            } catch {
              // Skip unreadable/offline single sample gracefully without aborting the full library run
              prediction = null;
            }
          }

          if (runTokenRef.current !== myToken) return;

          processedBursts++;

          if (prediction) {
            const batch: SubjectClassificationItem[] = job.targetAssetIds.map((assetId) => ({
              assetId,
              category: prediction!.category,
              confidence: prediction!.confidence,
              source: "ml",
            }));

            try {
              await desktopApi.saveSubjectClassifications(batch);
            } catch {
              // Still apply in-memory even if DB is momentarily busy
            }
            onApplyRef.current(batch);
            newlyClassified += batch.length;

            setProgress((prev) => ({
              ...prev,
              phase: "running",
              classifiedImages: Math.min(plan.totalActiveImages, baseClassified + newlyClassified),
              processedBursts,
              currentFile: job.sampleAsset.fileName,
              currentCategory: prediction!.category,
            }));
          } else {
            setProgress((prev) => ({
              ...prev,
              processedBursts,
            }));
          }

          // Yield cleanly between bursts (45ms idle breather in passive mode, 4ms in manual mode)
          await sleep(modeRef.current === "passive" ? PASSIVE_BURST_DELAY_MS : MANUAL_BURST_DELAY_MS);
        }

        if (runTokenRef.current !== myToken) return;
        runningRef.current = false;

        setProgress((prev) => ({
          ...prev,
          phase: "completed",
          classifiedImages: Math.min(plan.totalActiveImages, baseClassified + newlyClassified),
          processedBursts: plan.jobs.length,
          currentFile: "",
          pausedReason: null,
          completedAt: Date.now(),
        }));

        if (modeRef.current === "manual" && newlyClassified > 0) {
          onNotifyRef.current?.(
            `Subject detection complete: classified ${newlyClassified.toLocaleString()} photo${
              newlyClassified === 1 ? "" : "s"
            } (${plan.mlSampleCount.toLocaleString()} burst sample${plan.mlSampleCount === 1 ? "" : "s"}).`
          );
        }
      } catch (err) {
        if (runTokenRef.current !== myToken) return;
        runningRef.current = false;
        if (modeRef.current === "passive") {
          passiveFailedOnceRef.current = true;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const friendly = /fetch|network|failed to load|offline|ERR_/i.test(msg)
          ? "Could not download the local CLIP ML model. Connect to the internet once to download & cache it, then detection runs 100% offline."
          : `Subject ML model error: ${msg}`;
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
    [ensureModelInitialized, classifyAssetInWorker]
  );

  // Passive background detection trigger: gently auto-starts when unclassified photos exist & app settles
  const unclassifiedPhotoCount = assets.reduce(
    (cnt, a) => (!a.isTrashed && a.mediaType !== "video" && !a.subjectCategory ? cnt + 1 : cnt),
    0
  );

  useEffect(() => {
    if (
      unclassifiedPhotoCount === 0 ||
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
  }, [unclassifiedPhotoCount, isAppBusy, startLoop]);

  // Cleanup Web Worker on unmount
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

  const runDetection = useCallback(
    (options?: { forceReanalyze?: boolean }) => {
      const force = Boolean(options?.forceReanalyze);
      if (force && runningRef.current) {
        runTokenRef.current++;
        runningRef.current = false;
      }
      startLoop("manual", force);
    },
    [startLoop]
  );

  const pauseDetection = useCallback(() => {
    if (!runningRef.current) return;
    userPausedRef.current = true;
    setProgress((prev) => ({
      ...prev,
      phase: "paused",
      pausedReason: "Paused by user",
    }));
  }, []);

  const resumeDetection = useCallback(() => {
    if (!runningRef.current) {
      startLoop("manual", false);
      return;
    }
    userPausedRef.current = false;
    setProgress((prev) => ({
      ...prev,
      phase: "running",
      pausedReason: null,
    }));
  }, [startLoop]);

  const stopDetection = useCallback(() => {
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

  const setManualSubject = useCallback(async (assetIds: string[], category: SubjectCategory) => {
    const unique = Array.from(new Set(assetIds));
    if (unique.length === 0) return;
    const batch: SubjectClassificationItem[] = unique.map((assetId) => ({
      assetId,
      category,
      confidence: 1.0,
      source: "user",
    }));
    onApplyRef.current(batch);
    try {
      await desktopApi.saveSubjectClassifications(batch);
    } catch (e) {
      onNotifyRef.current?.(`Failed to save subject category: ${String(e)}`);
    }
  }, []);

  const isActive =
    progress.phase === "downloading" ||
    progress.phase === "loading" ||
    progress.phase === "running" ||
    progress.phase === "paused";

  return {
    progress,
    isActive,
    unclassifiedPhotoCount,
    runDetection,
    pauseDetection,
    resumeDetection,
    stopDetection,
    setManualSubject,
  };
}
