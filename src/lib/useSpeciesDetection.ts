import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Asset,
  SpeciesClassificationItem,
  SpeciesDetectionProgress,
} from "../types";
import { desktopApi, getAssetMediaUrl, isTauriRuntime } from "./api";
import type { BioRegion } from "./speciesGeography";
import { buildSpeciesBurstPlan } from "./speciesTaxonomy";
import type { SpeciesDecision, WildlifeCategory } from "./speciesTaxonomy";
import type {
  SpeciesWorkerInbound,
  SpeciesWorkerOutbound,
} from "./speciesClassifier.worker";

const PASSIVE_SETTLE_MS = 2800;
const PASSIVE_DELAY_MS = 55;
const MANUAL_DELAY_MS = 6;

const INITIAL_PROGRESS: SpeciesDetectionProgress = {
  phase: "idle",
  mode: "passive",
  backend: null,
  downloadPercent: 0,
  totalWildlifePhotos: 0,
  scannedWildlifePhotos: 0,
  taggedWildlifePhotos: 0,
  totalBursts: 0,
  processedBursts: 0,
  currentFile: "",
  currentLabel: null,
  currentLevel: null,
  currentGeoUsed: null,
  pausedReason: null,
  error: null,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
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
        const maxSide = 384;
        const nw = img.naturalWidth || 384;
        const nh = img.naturalHeight || 384;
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

export function useSpeciesDetection(opts: {
  assets: Asset[];
  /**
   * True ONLY when initial Subject Classification (birds / animals / people / landscape) is complete.
   * Passive species detection strictly waits for this flag before auto-starting.
   */
  subjectClassificationComplete: boolean;
  /** Polite pause while full-screen viewing, scanning, copying, or other detection is active */
  isAppBusy: boolean;
  onApplySpecies: (items: SpeciesClassificationItem[]) => void;
  onResetLocalSpeciesScans?: () => void;
  onNotify?: (msg: string) => void;
}) {
  const {
    assets,
    subjectClassificationComplete,
    isAppBusy,
    onApplySpecies,
    onResetLocalSpeciesScans,
    onNotify,
  } = opts;

  const [progress, setProgress] = useState<SpeciesDetectionProgress>(INITIAL_PROGRESS);

  const assetsRef = useRef<Asset[]>(assets);
  assetsRef.current = assets;
  const isBusyRef = useRef<boolean>(isAppBusy);
  isBusyRef.current = isAppBusy;
  const onApplyRef = useRef(onApplySpecies);
  onApplyRef.current = onApplySpecies;
  const onResetRef = useRef(onResetLocalSpeciesScans);
  onResetRef.current = onResetLocalSpeciesScans;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const workerRef = useRef<Worker | null>(null);
  const pendingReqsRef = useRef<
    Map<
      string,
      {
        resolve: (decision: SpeciesDecision | null) => void;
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

    const worker = new Worker(new URL("./speciesClassifier.worker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (event: MessageEvent<SpeciesWorkerOutbound>) => {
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
          pending.resolve(msg.decision);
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
      const err = new Error(ev.message || "Species worker failed");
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

  const ensureModelReady = useCallback(async () => {
    if (modelReadyRef.current) return;
    const worker = ensureWorker();
    await new Promise<void>((resolve, reject) => {
      readyResolveRef.current = resolve;
      readyRejectRef.current = reject;
      const msg: SpeciesWorkerInbound = { type: "init" };
      worker.postMessage(msg);
    });
  }, [ensureWorker]);

  const identifyAssetInWorker = useCallback(
    async (
      asset: Asset,
      category: WildlifeCategory,
      geoRegion: BioRegion | null
    ): Promise<SpeciesDecision | null> => {
      const worker = ensureWorker();
      let payload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
        | null = null;

      if (isTauriRuntime()) {
        const buf = await desktopApi.getSpeciesDetectionImage(asset.id);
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

      const requestId = `sp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise<SpeciesDecision | null>((resolve, reject) => {
        pendingReqsRef.current.set(requestId, { resolve, reject });
        const msg: SpeciesWorkerInbound = {
          type: "identify",
          requestId,
          category,
          geoRegion,
          payload: payload!,
        };
        worker.postMessage(msg, [payload!.buffer]);
      });
    },
    [ensureWorker]
  );

  // Wildlife photo counters (Birds + Animals only)
  const wildlifeStats = useMemo(() => {
    let total = 0;
    let unscanned = 0;
    let tagged = 0;
    for (const a of assets) {
      if (
        a.isTrashed ||
        a.mediaType === "video" ||
        (a.subjectCategory !== "birds" && a.subjectCategory !== "animals")
      ) {
        continue;
      }
      total++;
      if (!a.speciesScanned) unscanned++;
      if (a.speciesName) tagged++;
    }
    return { total, unscanned, scanned: total - unscanned, tagged };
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
        await desktopApi.resetSpeciesScans().catch(() => {});
        onResetRef.current?.();
      }

      const plan = buildSpeciesBurstPlan(assetsRef.current, {
        forceRescan,
        preserveUserOverrides: true,
      });

      if (plan.jobs.length === 0) {
        if (mode === "manual") {
          onNotifyRef.current?.(
            plan.totalWildlifePhotos === 0
              ? "No Birds or Animals photos detected yet — run Subject Detection first."
              : "All Birds and Animals photos have already been analyzed for species."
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

      const baseScanned = forceRescan
        ? plan.totalWildlifePhotos - plan.pendingPhotos
        : plan.alreadyScannedPhotos;
      let scannedInRun = 0;
      let taggedInRun = 0;
      let processedBursts = 0;

      setProgress({
        phase: modelReadyRef.current ? "running" : "loading",
        mode,
        backend: backendRef.current,
        downloadPercent: modelReadyRef.current ? 100 : 0,
        totalWildlifePhotos: plan.totalWildlifePhotos,
        scannedWildlifePhotos: baseScanned,
        taggedWildlifePhotos: 0,
        totalBursts: plan.jobs.length,
        processedBursts: 0,
        currentFile: plan.jobs[0]?.sampleAsset.fileName || "",
        currentLabel: null,
        currentLevel: null,
        currentGeoUsed: plan.jobs[0]?.geo?.regionLabel || null,
        pausedReason: null,
        error: null,
      });

      try {
        if (plan.mlSampleCount > 0) {
          await ensureModelReady();
        }
        if (runTokenRef.current !== myToken) return;

        setProgress((prev) => ({
          ...prev,
          phase: "running",
          backend: backendRef.current,
        }));

        for (const job of plan.jobs) {
          if (runTokenRef.current !== myToken) return;

          while (
            runTokenRef.current === myToken &&
            (userPausedRef.current || (modeRef.current === "passive" && isBusyRef.current))
          ) {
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
          if (runTokenRef.current !== myToken) return;

          setProgress((prev) => ({
            ...prev,
            phase: "running",
            pausedReason: null,
            currentFile: job.sampleAsset.fileName,
            currentGeoUsed: job.geo?.regionLabel || null,
          }));

          let batchItems: SpeciesClassificationItem[];
          let displayLabel: string | null = null;
          let displayLevel: "species" | "family" | null = null;

          if (job.inherited) {
            displayLabel = job.inherited.speciesName;
            displayLevel = job.inherited.speciesLevel;
            batchItems = job.targetAssetIds.map((assetId) => ({
              assetId,
              speciesName: job.inherited!.speciesName,
              speciesFamily: job.inherited!.speciesFamily,
              speciesLevel: job.inherited!.speciesLevel,
              confidence: job.inherited!.confidence,
              source: "ml",
              geoRegion: job.inherited!.geoRegion,
            }));
          } else {
            let decision: SpeciesDecision | null = null;
            try {
              decision = await identifyAssetInWorker(
                job.sampleAsset,
                job.category,
                job.geo?.region ?? null
              );
            } catch {
              decision = null;
            }
            if (runTokenRef.current !== myToken) return;

            displayLabel = decision?.label ?? null;
            displayLevel = decision?.level ?? null;
            batchItems = job.targetAssetIds.map((assetId) => ({
              assetId,
              speciesName: decision?.label ?? null,
              speciesFamily: decision?.family ?? null,
              speciesLevel: decision?.level ?? null,
              confidence: decision?.confidence ?? null,
              source: "ml",
              geoRegion: job.geo?.regionLabel ?? null,
            }));
          }

          if (runTokenRef.current !== myToken) return;

          try {
            await desktopApi.saveSpeciesClassifications(batchItems);
          } catch {
            // Still apply in-memory if DB is busy
          }
          onApplyRef.current(batchItems);

          processedBursts++;
          scannedInRun += batchItems.length;
          if (displayLabel) {
            taggedInRun += batchItems.length;
          }

          setProgress((prev) => ({
            ...prev,
            phase: "running",
            scannedWildlifePhotos: Math.min(plan.totalWildlifePhotos, baseScanned + scannedInRun),
            taggedWildlifePhotos: taggedInRun,
            processedBursts,
            currentFile: job.sampleAsset.fileName,
            currentLabel: displayLabel,
            currentLevel: displayLevel,
            currentGeoUsed: job.geo?.regionLabel || null,
          }));

          await sleep(modeRef.current === "passive" ? PASSIVE_DELAY_MS : MANUAL_DELAY_MS);
        }

        if (runTokenRef.current !== myToken) return;
        runningRef.current = false;

        setProgress((prev) => ({
          ...prev,
          phase: "completed",
          scannedWildlifePhotos: plan.totalWildlifePhotos,
          processedBursts: plan.jobs.length,
          currentFile: "",
          pausedReason: null,
        }));

        if (modeRef.current === "manual") {
          onNotifyRef.current?.(
            `Species detection complete: tagged ${taggedInRun.toLocaleString()} wildlife photo${
              taggedInRun === 1 ? "" : "s"
            }.`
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
          ? "Species detection could not start. Check your internet connection and try again."
          : "Species detection paused due to an unexpected error. Click Retry to continue.";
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
    [ensureModelReady, identifyAssetInWorker]
  );

  // Strict Stage-2 passive trigger: ONLY auto-starts AFTER initial Subject classification is complete!
  useEffect(() => {
    if (
      !subjectClassificationComplete ||
      wildlifeStats.unscanned === 0 ||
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
  }, [subjectClassificationComplete, wildlifeStats.unscanned, isAppBusy, startLoop]);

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

  const runSpeciesDetection = useCallback(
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

  const pauseSpeciesDetection = useCallback(() => {
    if (!runningRef.current) return;
    userPausedRef.current = true;
    setProgress((prev) => ({ ...prev, phase: "paused", pausedReason: "Paused" }));
  }, []);

  const resumeSpeciesDetection = useCallback(() => {
    if (!runningRef.current) {
      startLoop("manual", false);
      return;
    }
    userPausedRef.current = false;
    setProgress((prev) => ({ ...prev, phase: "running", pausedReason: null }));
  }, [startLoop]);

  const stopSpeciesDetection = useCallback(() => {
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

  const setManualSpecies = useCallback(
    async (assetIds: string[], rawName: string, family?: string | null) => {
      const unique = Array.from(new Set(assetIds));
      if (unique.length === 0) return;
      const cleaned = rawName.trim();
      const batch: SpeciesClassificationItem[] = unique.map((assetId) => ({
        assetId,
        speciesName: cleaned || null,
        speciesFamily: cleaned ? (family?.trim() || cleaned) : null,
        speciesLevel: cleaned ? "species" : null,
        confidence: cleaned ? 1.0 : null,
        source: "user",
        geoRegion: null,
      }));
      onApplyRef.current(batch);
      try {
        await desktopApi.saveSpeciesClassifications(batch);
      } catch (e) {
        onNotifyRef.current?.(`Failed to save species tag: ${String(e)}`);
      }
    },
    []
  );

  const isSpeciesDetecting =
    progress.phase === "downloading" ||
    progress.phase === "loading" ||
    progress.phase === "running" ||
    progress.phase === "paused";

  return {
    speciesProgress: progress,
    isSpeciesDetecting,
    wildlifePhotosTotal: wildlifeStats.total,
    unscannedWildlifePhotos: wildlifeStats.unscanned,
    taggedWildlifePhotos: wildlifeStats.tagged,
    runSpeciesDetection,
    pauseSpeciesDetection,
    resumeSpeciesDetection,
    stopSpeciesDetection,
    setManualSpecies,
  };
}
