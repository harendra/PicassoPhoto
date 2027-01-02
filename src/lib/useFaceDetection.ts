import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Asset,
  DetectedFaceInput,
  FaceDetectionProgress,
  PersonCluster,
} from "../types";
import { desktopApi, getAssetMediaUrl, isTauriRuntime } from "./api";
import {
  LocalPersonClusterState,
  mergeDetectedFacesIntoLocalPeople,
} from "./faceUtils";
import type { FaceWorkerInbound, FaceWorkerOutbound } from "./faceDetector.worker";

const LOCAL_STORAGE_PEOPLE_KEY = "picasso:peopleClusters";
const LOCAL_STORAGE_SCANNED_KEY = "picasso:faceScannedAssetIds";
const PASSIVE_SETTLE_MS = 2600;
const PASSIVE_DELAY_MS = 60;
const MANUAL_DELAY_MS = 8;

const INITIAL_PROGRESS: FaceDetectionProgress = {
  phase: "idle",
  mode: "passive",
  backend: null,
  totalPeoplePhotos: 0,
  scannedPeoplePhotos: 0,
  detectedFacesCount: 0,
  peopleCount: 0,
  currentFile: "",
  pausedReason: null,
  error: null,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function getLocalModelBaseUrl(): string {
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
        const maxEdge = 960;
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

function loadPreviewPeople(): LocalPersonClusterState[] {
  if (isTauriRuntime()) return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_PEOPLE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore storage error
  }
  return [];
}

function loadPreviewScannedSet(): Set<string> {
  if (isTauriRuntime()) return new Set();
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_SCANNED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed);
    }
  } catch {
    // Ignore storage error
  }
  return new Set();
}

export function useFaceDetection(opts: {
  assets: Asset[];
  /** Pause passive face detection while Subject ML, scanning, copying, or full-screen viewing is active */
  isAppBusy: boolean;
  onMarkAssetsFaceScanned: (assetIds: string[]) => void;
  onPeopleUpdated: (people: PersonCluster[]) => void;
  onNotify?: (msg: string) => void;
}) {
  const { assets, isAppBusy, onMarkAssetsFaceScanned, onPeopleUpdated, onNotify } = opts;

  const [people, setPeople] = useState<LocalPersonClusterState[]>(() => loadPreviewPeople());
  const [progress, setProgress] = useState<FaceDetectionProgress>(INITIAL_PROGRESS);
  const previewScannedRef = useRef<Set<string>>(loadPreviewScannedSet());

  const peopleRef = useRef<LocalPersonClusterState[]>(people);
  peopleRef.current = people;
  const assetsRef = useRef<Asset[]>(assets);
  assetsRef.current = assets;
  const isBusyRef = useRef<boolean>(isAppBusy);
  isBusyRef.current = isAppBusy;
  const onMarkScannedRef = useRef(onMarkAssetsFaceScanned);
  onMarkScannedRef.current = onMarkAssetsFaceScanned;
  const onPeopleUpdatedRef = useRef(onPeopleUpdated);
  onPeopleUpdatedRef.current = onPeopleUpdated;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const workerRef = useRef<Worker | null>(null);
  const pendingReqsRef = useRef<
    Map<
      string,
      {
        resolve: (faces: DetectedFaceInput[]) => void;
        reject: (err: Error) => void;
      }
    >
  >(new Map());
  const readyResolveRef = useRef<(() => void) | null>(null);
  const readyRejectRef = useRef<((err: Error) => void) | null>(null);
  const modelReadyRef = useRef<boolean>(false);
  const backendRef = useRef<string | null>(null);

  const runTokenRef = useRef<number>(0);
  const runningRef = useRef<boolean>(false);
  const modeRef = useRef<"passive" | "manual">("passive");
  const userPausedRef = useRef<boolean>(false);
  const userStoppedPassiveRef = useRef<boolean>(false);
  const passiveFailedOnceRef = useRef<boolean>(false);

  const commitPeople = useCallback((next: LocalPersonClusterState[]) => {
    peopleRef.current = next;
    setPeople(next);
    onPeopleUpdatedRef.current(next);
    if (!isTauriRuntime()) {
      try {
        window.localStorage.setItem(LOCAL_STORAGE_PEOPLE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
    }
  }, []);

  // Load persisted People clusters from SQLite on native startup
  useEffect(() => {
    if (!isTauriRuntime()) {
      if (peopleRef.current.length > 0) {
        onPeopleUpdatedRef.current(peopleRef.current);
      }
      return;
    }
    let cancelled = false;
    desktopApi
      .listPeople()
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          commitPeople(list);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [commitPeople]);

  const ensureWorker = useCallback((): Worker => {
    if (workerRef.current) return workerRef.current;

    const worker = new Worker(new URL("./faceDetector.worker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (event: MessageEvent<FaceWorkerOutbound>) => {
      const msg = event.data;
      if (msg.type === "status") {
        setProgress((prev) => ({
          ...prev,
          phase: "loading",
          currentFile: msg.message,
          error: null,
        }));
      } else if (msg.type === "ready") {
        modelReadyRef.current = true;
        backendRef.current = msg.backend;
        setProgress((prev) => ({
          ...prev,
          backend: msg.backend,
          phase: runningRef.current ? "running" : prev.phase,
        }));
        readyResolveRef.current?.();
        readyResolveRef.current = null;
        readyRejectRef.current = null;
      } else if (msg.type === "result") {
        const p = pendingReqsRef.current.get(msg.requestId);
        if (p) {
          pendingReqsRef.current.delete(msg.requestId);
          p.resolve(msg.faces);
        }
      } else if (msg.type === "error") {
        if (msg.requestId) {
          const p = pendingReqsRef.current.get(msg.requestId);
          if (p) {
            pendingReqsRef.current.delete(msg.requestId);
            p.reject(new Error(msg.message));
          }
        } else {
          readyRejectRef.current?.(new Error(msg.message));
          readyResolveRef.current = null;
          readyRejectRef.current = null;
        }
      }
    };

    worker.onerror = (ev) => {
      const err = new Error(ev.message || "Face ML worker crashed");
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
    const modelBaseUrl = getLocalModelBaseUrl();
    await new Promise<void>((resolve, reject) => {
      readyResolveRef.current = resolve;
      readyRejectRef.current = reject;
      const msg: FaceWorkerInbound = { type: "init", modelBaseUrl };
      worker.postMessage(msg);
    });
  }, [ensureWorker]);

  const detectAssetFacesInWorker = useCallback(
    async (asset: Asset): Promise<DetectedFaceInput[]> => {
      const worker = ensureWorker();
      const modelBaseUrl = getLocalModelBaseUrl();

      let payload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
        | null = null;

      if (isTauriRuntime()) {
        const buf = await desktopApi.getFaceDetectionImage(asset.id);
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

      if (!payload) return [];

      const requestId = `face-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise<DetectedFaceInput[]>((resolve, reject) => {
        pendingReqsRef.current.set(requestId, { resolve, reject });
        const msg: FaceWorkerInbound = {
          type: "detect",
          requestId,
          modelBaseUrl,
          payload: payload!,
        };
        worker.postMessage(msg, [payload!.buffer]);
      });
    },
    [ensureWorker]
  );

  // Strictly scoped to active photos identified as "people" by the Subject ML model!
  const peoplePhotosStats = useMemo(() => {
    let total = 0;
    let unscanned = 0;
    for (const a of assets) {
      if (a.isTrashed || a.mediaType === "video" || a.subjectCategory !== "people") continue;
      total++;
      const alreadyScanned = Boolean(a.faceScanned) || previewScannedRef.current.has(a.id);
      if (!alreadyScanned) unscanned++;
    }
    return { total, unscanned, scanned: total - unscanned };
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

      // Strictly filter ONLY to active photos classified as "people" by the Subject model
      const allPeoplePhotos = assetsRef.current
        .filter((a) => !a.isTrashed && a.mediaType !== "video" && a.subjectCategory === "people")
        .sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : a.effectiveDate > b.effectiveDate ? -1 : 0));

      if (forceRescan) {
        if (isTauriRuntime()) {
          await desktopApi.resetFaceScans().catch(() => {});
        } else {
          previewScannedRef.current.clear();
          try {
            window.localStorage.removeItem(LOCAL_STORAGE_SCANNED_KEY);
          } catch {
            // Ignore
          }
        }
      }

      const targets = forceRescan
        ? allPeoplePhotos
        : allPeoplePhotos.filter(
            (a) => !a.faceScanned && !previewScannedRef.current.has(a.id)
          );

      if (targets.length === 0) {
        if (mode === "manual") {
          onNotifyRef.current?.(
            allPeoplePhotos.length === 0
              ? 'No photos are classified as "People" yet — run Subject Detection first.'
              : "All People photos have already been scanned for faces."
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

      const alreadyDone = allPeoplePhotos.length - targets.length;
      let scannedInRun = 0;
      let facesFoundInRun = 0;

      setProgress({
        phase: modelReadyRef.current ? "running" : "loading",
        mode,
        backend: backendRef.current,
        totalPeoplePhotos: allPeoplePhotos.length,
        scannedPeoplePhotos: alreadyDone,
        detectedFacesCount: 0,
        peopleCount: peopleRef.current.length,
        currentFile: targets[0]?.fileName || "",
        pausedReason: null,
        error: null,
      });

      try {
        await ensureModelReady();
        if (runTokenRef.current !== myToken) return;

        setProgress((prev) => ({
          ...prev,
          phase: "running",
          backend: backendRef.current,
        }));

        for (const photo of targets) {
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
            currentFile: photo.fileName,
          }));

          let detectedFaces: DetectedFaceInput[] = [];
          try {
            detectedFaces = await detectAssetFacesInWorker(photo);
          } catch {
            detectedFaces = [];
          }
          if (runTokenRef.current !== myToken) return;

          scannedInRun++;
          facesFoundInRun += detectedFaces.length;

          if (isTauriRuntime()) {
            const updatedPeople = await desktopApi.saveAssetFaces(photo.id, detectedFaces);
            if (updatedPeople) {
              commitPeople(updatedPeople);
            }
          } else {
            previewScannedRef.current.add(photo.id);
            try {
              window.localStorage.setItem(
                LOCAL_STORAGE_SCANNED_KEY,
                JSON.stringify(Array.from(previewScannedRef.current))
              );
            } catch {
              // Ignore
            }
            const nextPeople = mergeDetectedFacesIntoLocalPeople(
              peopleRef.current,
              photo.id,
              detectedFaces
            );
            commitPeople(nextPeople);
          }

          onMarkScannedRef.current([photo.id]);

          setProgress((prev) => ({
            ...prev,
            phase: "running",
            scannedPeoplePhotos: Math.min(allPeoplePhotos.length, alreadyDone + scannedInRun),
            detectedFacesCount: facesFoundInRun,
            peopleCount: peopleRef.current.length,
            currentFile: photo.fileName,
          }));

          await sleep(modeRef.current === "passive" ? PASSIVE_DELAY_MS : MANUAL_DELAY_MS);
        }

        if (runTokenRef.current !== myToken) return;
        runningRef.current = false;

        setProgress((prev) => ({
          ...prev,
          phase: "completed",
          scannedPeoplePhotos: allPeoplePhotos.length,
          peopleCount: peopleRef.current.length,
          currentFile: "",
          pausedReason: null,
        }));

        if (modeRef.current === "manual") {
          onNotifyRef.current?.(
            `Face detection complete: found ${facesFoundInRun.toLocaleString()} face${
              facesFoundInRun === 1 ? "" : "s"
            } across ${scannedInRun.toLocaleString()} People photo${
              scannedInRun === 1 ? "" : "s"
            } (${peopleRef.current.length} ${peopleRef.current.length === 1 ? "person" : "people"}).`
          );
        }
      } catch (err) {
        if (runTokenRef.current !== myToken) return;
        runningRef.current = false;
        if (modeRef.current === "passive") {
          passiveFailedOnceRef.current = true;
        }
        const friendly = "Face detection could not complete. Click Detect Faces to try again.";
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
    [ensureModelReady, detectAssetFacesInWorker, commitPeople]
  );

  // Passive background auto-start ONLY for unscanned photos classified as "people"
  useEffect(() => {
    if (
      peoplePhotosStats.unscanned === 0 ||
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
  }, [peoplePhotosStats.unscanned, isAppBusy, startLoop]);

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

  const runFaceDetection = useCallback(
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

  const pauseFaceDetection = useCallback(() => {
    if (!runningRef.current) return;
    userPausedRef.current = true;
    setProgress((prev) => ({ ...prev, phase: "paused", pausedReason: "Paused by user" }));
  }, []);

  const resumeFaceDetection = useCallback(() => {
    if (!runningRef.current) {
      startLoop("manual", false);
      return;
    }
    userPausedRef.current = false;
    setProgress((prev) => ({ ...prev, phase: "running", pausedReason: null }));
  }, [startLoop]);

  const stopFaceDetection = useCallback(() => {
    runTokenRef.current++;
    runningRef.current = false;
    userPausedRef.current = false;
    userStoppedPassiveRef.current = true;
    setProgress((prev) => ({ ...prev, phase: "idle", pausedReason: null, currentFile: "" }));
  }, []);

  const renamePerson = useCallback(
    async (personId: string, rawName: string) => {
      const trimmed = rawName.trim();
      if (isTauriRuntime()) {
        const updated = await desktopApi.renamePerson(personId, trimmed);
        if (updated) {
          commitPeople(updated);
        }
      } else {
        const next = peopleRef.current.map((p) =>
          p.id === personId
            ? {
                ...p,
                name: trimmed || "Unnamed Person",
                isNamed: trimmed.length > 0,
              }
            : p
        );
        commitPeople(next);
      }
      if (trimmed) {
        onNotifyRef.current?.(`Named person "${trimmed}" — you can now search "${trimmed}" in the search bar.`);
      }
    },
    [commitPeople]
  );

  const mergePeople = useCallback(
    async (sourcePersonId: string, targetPersonId: string) => {
      if (sourcePersonId === targetPersonId) return;
      if (isTauriRuntime()) {
        const updated = await desktopApi.mergePeople(sourcePersonId, targetPersonId);
        if (updated) {
          commitPeople(updated);
          onNotifyRef.current?.("Merged duplicate face clusters into one person.");
        }
      } else {
        const src = peopleRef.current.find((p) => p.id === sourcePersonId);
        const dst = peopleRef.current.find((p) => p.id === targetPersonId);
        if (!src || !dst) return;
        const mergedIds = Array.from(new Set([...dst.assetIds, ...src.assetIds]));
        const useSrcAvatar =
          Boolean(src.avatarDataUrl) && (src.bestSharpness ?? 0) > (dst.bestSharpness ?? 0);
        const next = peopleRef.current
          .filter((p) => p.id !== sourcePersonId)
          .map((p) =>
            p.id === targetPersonId
              ? {
                  ...p,
                  assetIds: mergedIds,
                  assetCount: mergedIds.length,
                  avatarDataUrl: useSrcAvatar ? src.avatarDataUrl : dst.avatarDataUrl,
                  coverAssetId: useSrcAvatar ? src.coverAssetId : dst.coverAssetId,
                  bestSharpness: Math.max(src.bestSharpness ?? 0, dst.bestSharpness ?? 0),
                }
              : p
          );
        commitPeople(next);
        onNotifyRef.current?.(`Merged into "${dst.name}".`);
      }
    },
    [commitPeople]
  );

  const toggleHidePerson = useCallback(
    async (personId: string, hidden: boolean) => {
      if (isTauriRuntime()) {
        const updated = await desktopApi.setPersonHidden(personId, hidden);
        if (updated) {
          commitPeople(updated);
        }
      } else {
        const next = peopleRef.current.map((p) =>
          p.id === personId ? { ...p, isHidden: hidden } : p
        );
        commitPeople(next);
      }
      onNotifyRef.current?.(hidden ? "Person hidden." : "Person restored.");
    },
    [commitPeople]
  );

  const isFaceDetecting =
    progress.phase === "loading" || progress.phase === "running" || progress.phase === "paused";

  return {
    people,
    faceProgress: progress,
    isFaceDetecting,
    peoplePhotosTotal: peoplePhotosStats.total,
    unscannedPeoplePhotos: peoplePhotosStats.unscanned,
    runFaceDetection,
    pauseFaceDetection,
    resumeFaceDetection,
    stopFaceDetection,
    renamePerson,
    mergePeople,
    toggleHidePerson,
  };
}
