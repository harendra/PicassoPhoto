/// <reference lib="webworker" />

import * as faceapi from "@vladmandic/face-api";
import { env, pipeline, RawImage } from "@huggingface/transformers";
import type { SubjectCategory } from "../types";
import { classifyImageQuality } from "./qualityMetrics";
import type { PixelBox, QualityEvaluationResult } from "./qualityMetrics";

export const QUALITY_DETECTOR_MODEL_ID = "onnx-community/owlvit-base-patch32-ONNX";
const FACE_CDN_MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model";

export type QualityWorkerInbound =
  | { type: "init"; faceModelBaseUrl: string; needObjectDetector: boolean }
  | {
      type: "evaluate";
      requestId: string;
      subjectCategory: SubjectCategory | null;
      speciesFamily: string | null;
      faceModelBaseUrl: string;
      payload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number };
    };

export type QualityWorkerOutbound =
  | {
      type: "model-progress";
      phase: "downloading" | "loading";
      percent: number;
    }
  | {
      type: "ready";
      backend: "webgpu" | "wasm";
    }
  | {
      type: "result";
      requestId: string;
      evaluation: QualityEvaluationResult;
      elapsedMs: number;
    }
  | {
      type: "error";
      requestId?: string;
      message: string;
    };

env.allowLocalModels = false;
env.allowRemoteModels = true;
env.useBrowserCache = true;
if (env.backends?.onnx?.wasm && !self.crossOriginIsolated) {
  env.backends.onnx.wasm.numThreads = 1;
}

function post(msg: QualityWorkerOutbound) {
  self.postMessage(msg);
}

// ----------------------------------------------------------------------------
// 1. Offline Face & 68-Point Eye Landmark Engine (for "people" photos)
// ----------------------------------------------------------------------------

let faceEnvReady = false;
function configureFaceWorkerEnv() {
  if (faceEnvReady) return;
  faceEnvReady = true;
  const offscreenCanvasCtor =
    typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : (function DummyCanvas() {} as unknown);
  const offscreenCtxCtor =
    typeof OffscreenCanvasRenderingContext2D !== "undefined"
      ? OffscreenCanvasRenderingContext2D
      : (function DummyCtx() {} as unknown);
  const imageDataCtor =
    typeof ImageData !== "undefined" ? ImageData : (function DummyImageData() {} as unknown);

  faceapi.env.setEnv({
    Canvas: offscreenCanvasCtor as unknown as typeof HTMLCanvasElement,
    CanvasRenderingContext2D: offscreenCtxCtor as unknown as typeof CanvasRenderingContext2D,
    Image: (function DummyImg() {} as unknown) as typeof HTMLImageElement,
    ImageData: imageDataCtor as typeof ImageData,
    Video: (function DummyVideo() {} as unknown) as typeof HTMLVideoElement,
    createCanvasElement: () => (new OffscreenCanvas(1, 1) as unknown) as HTMLCanvasElement,
    createImageElement: () => {
      throw new Error("HTMLImageElement unavailable in worker");
    },
    createVideoElement: () => {
      throw new Error("HTMLVideoElement unavailable in worker");
    },
    fetch: (url: string, init?: RequestInit) => self.fetch(url, init),
    readFile: () => {
      throw new Error("Filesystem readFile unavailable in worker");
    },
  });
}

let faceInitPromise: Promise<void> | null = null;
let faceLoaded = false;

async function ensureFaceLandmarkModels(faceModelBaseUrl: string): Promise<boolean> {
  if (faceLoaded) return true;
  if (faceInitPromise) {
    try {
      await faceInitPromise;
      return faceLoaded;
    } catch {
      return false;
    }
  }
  faceInitPromise = (async () => {
    configureFaceWorkerEnv();
    const tf = faceapi.tf as unknown as {
      setBackend: (name: string) => Promise<boolean>;
      ready: () => Promise<void>;
    };
    for (const candidate of ["webgl", "cpu"]) {
      try {
        const ok = await tf.setBackend(candidate);
        if (ok) {
          await tf.ready();
          break;
        }
      } catch {
        // try next
      }
    }
    const loadBoth = async (uri: string) => {
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(uri),
        faceapi.nets.faceLandmark68Net.loadFromUri(uri),
      ]);
    };
    try {
      await loadBoth(faceModelBaseUrl);
    } catch {
      await loadBoth(FACE_CDN_MODEL_URL);
    }
    faceLoaded = true;
  })().catch((err) => {
    faceInitPromise = null;
    throw err;
  });

  try {
    await faceInitPromise;
    return faceLoaded;
  } catch {
    return false;
  }
}

function pointsToPaddedEyeBox(
  pts: Array<{ x: number; y: number }>,
  imgW: number,
  imgH: number
): PixelBox | null {
  if (!pts || pts.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const ew = Math.max(8, maxX - minX);
  const eh = Math.max(8, maxY - minY);
  // Generous anatomical padding around eyelids, iris & lashes
  const padX = Math.max(5, ew * 0.45);
  const padY = Math.max(6, Math.max(eh * 0.9, ew * 0.35));
  const x = Math.max(0, Math.floor(minX - padX));
  const y = Math.max(0, Math.floor(minY - padY));
  const right = Math.min(imgW, Math.ceil(maxX + padX));
  const bottom = Math.min(imgH, Math.ceil(maxY + padY));
  if (right - x < 10 || bottom - y < 10) return null;
  return { x, y, width: right - x, height: bottom - y };
}

async function locateHumanFaceAndEyes(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  faceModelBaseUrl: string
): Promise<{ subjectBox: PixelBox | null; eyeBoxes: PixelBox[] }> {
  const ready = await ensureFaceLandmarkModels(faceModelBaseUrl);
  if (!ready) return { subjectBox: null, eyeBoxes: [] };

  // Build RGB Tensor3D directly without DOM
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  const tf = faceapi.tf as unknown as {
    tensor3d: (values: Uint8Array, shape: [number, number, number], dtype: "int32") => unknown;
    dispose: (t: unknown) => void;
  };
  const tensor = tf.tensor3d(rgb, [height, width, 3], "int32");
  try {
    const detections = await faceapi
      .detectAllFaces(
        tensor as unknown as faceapi.TNetInput,
        new faceapi.SsdMobilenetv1Options({ minConfidence: 0.45 })
      )
      .withFaceLandmarks();

    if (!detections || detections.length === 0) {
      return { subjectBox: null, eyeBoxes: [] };
    }

    // Prioritize the largest / primary foreground face
    detections.sort(
      (a, b) =>
        b.detection.box.width * b.detection.box.height -
        a.detection.box.width * a.detection.box.height
    );
    const primary = detections[0];
    const fb = primary.detection.box;
    const subjectBox: PixelBox = {
      x: Math.max(0, Math.floor(fb.x)),
      y: Math.max(0, Math.floor(fb.y)),
      width: Math.min(width, Math.ceil(fb.width)),
      height: Math.min(height, Math.ceil(fb.height)),
    };

    const eyeBoxes: PixelBox[] = [];
    const leftEye = pointsToPaddedEyeBox(primary.landmarks.getLeftEye(), width, height);
    const rightEye = pointsToPaddedEyeBox(primary.landmarks.getRightEye(), width, height);
    if (leftEye) eyeBoxes.push(leftEye);
    if (rightEye) eyeBoxes.push(rightEye);

    return { subjectBox, eyeBoxes };
  } catch {
    return { subjectBox: null, eyeBoxes: [] };
  } finally {
    tf.dispose(tensor);
  }
}

// ----------------------------------------------------------------------------
// 2. Open-Vocabulary Zero-Shot Subject & Eye Detector (OWL-ViT for Birds/Animals/People)
// ----------------------------------------------------------------------------

interface OwlDetection {
  score: number;
  label: string;
  box: { xmin: number; ymin: number; xmax: number; ymax: number };
}

type OwlDetectorFn = (
  image: RawImage,
  labels: string[],
  options?: { threshold?: number; top_k?: number | null; percentage?: boolean }
) => Promise<OwlDetection[]>;

let owlPromise: Promise<{ detector: OwlDetectorFn; backend: "webgpu" | "wasm" }> | null = null;
let loadedOwl: { detector: OwlDetectorFn; backend: "webgpu" | "wasm" } | null = null;

async function hasUsableWebGpu(): Promise<boolean> {
  try {
    const nav = self.navigator as Navigator & {
      gpu?: { requestAdapter?: () => Promise<unknown | null> };
    };
    if (!nav?.gpu?.requestAdapter) return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function loadOwlOnDevice(
  device: "webgpu" | "wasm",
  onProgress?: (info: {
    status?: string;
    file?: string;
    loaded?: number;
    total?: number;
    progress?: number;
  }) => void
): Promise<{ detector: OwlDetectorFn; backend: "webgpu" | "wasm" }> {
  const det = (await pipeline("zero-shot-object-detection", QUALITY_DETECTOR_MODEL_ID, {
    dtype: "q8",
    device,
    progress_callback: onProgress,
  })) as unknown as OwlDetectorFn;
  return { detector: det, backend: device };
}

async function ensureOwlDetector(
  forceWasm = false
): Promise<{ detector: OwlDetectorFn; backend: "webgpu" | "wasm" }> {
  if (forceWasm && loadedOwl?.backend === "webgpu") {
    loadedOwl = null;
    owlPromise = null;
  }
  if (loadedOwl) return loadedOwl;
  if (owlPromise) return owlPromise;

  owlPromise = (async () => {
    const fileTotals = new Map<string, { loaded: number; total: number }>();
    let lastPostedPct = -1;

    const onProgress = (info: {
      status?: string;
      file?: string;
      loaded?: number;
      total?: number;
      progress?: number;
    }) => {
      const file = info.file || "";
      if (info.status === "progress" && file) {
        const total = info.total && info.total > 0 ? info.total : 100;
        const loaded =
          info.loaded != null
            ? Math.min(total, info.loaded)
            : Math.round(((info.progress || 0) / 100) * total);
        fileTotals.set(file, { loaded, total });
      } else if (info.status === "done" && file) {
        const cur = fileTotals.get(file);
        if (cur) fileTotals.set(file, { loaded: cur.total, total: cur.total });
      }

      let sumLoaded = 0;
      let sumTotal = 0;
      for (const v of fileTotals.values()) {
        sumLoaded += v.loaded;
        sumTotal += v.total;
      }
      const pct = sumTotal > 0 ? Math.min(99, Math.round((sumLoaded / sumTotal) * 100)) : 0;
      if (pct !== lastPostedPct || info.status === "initiate") {
        lastPostedPct = pct;
        post({
          type: "model-progress",
          phase: sumTotal > 0 && pct < 99 ? "downloading" : "loading",
          percent: pct,
        });
      }
    };

    post({ type: "model-progress", phase: "loading", percent: 0 });

    const preferWebGpu = !forceWasm && (await hasUsableWebGpu());
    let engine: { detector: OwlDetectorFn; backend: "webgpu" | "wasm" };
    if (preferWebGpu) {
      try {
        engine = await loadOwlOnDevice("webgpu", onProgress);
      } catch {
        engine = await loadOwlOnDevice("wasm", onProgress);
      }
    } else {
      engine = await loadOwlOnDevice("wasm", onProgress);
    }

    loadedOwl = engine;
    post({ type: "ready", backend: engine.backend });
    return engine;
  })().catch((err) => {
    owlPromise = null;
    throw err;
  });

  return owlPromise;
}

async function runOwlDetection(
  image: RawImage,
  labels: string[],
  options: { threshold?: number; top_k?: number | null; percentage?: boolean }
): Promise<OwlDetection[]> {
  const engine = await ensureOwlDetector();
  try {
    return await engine.detector(image, labels, options);
  } catch (err) {
    if (engine.backend === "webgpu") {
      const wasmEngine = await ensureOwlDetector(true);
      return await wasmEngine.detector(image, labels, options);
    }
    throw err;
  }
}

function normalizedDetToPixelBox(
  det: OwlDetection,
  offsetX: number,
  offsetY: number,
  regionW: number,
  regionH: number
): PixelBox | null {
  const xmin = Math.max(0, Math.min(1, det.box.xmin));
  const ymin = Math.max(0, Math.min(1, det.box.ymin));
  const xmax = Math.max(xmin, Math.min(1, det.box.xmax));
  const ymax = Math.max(ymin, Math.min(1, det.box.ymax));
  const x = Math.floor(offsetX + xmin * regionW);
  const y = Math.floor(offsetY + ymin * regionH);
  const width = Math.ceil((xmax - xmin) * regionW);
  const height = Math.ceil((ymax - ymin) * regionH);
  if (width < 8 || height < 8) return null;
  return { x, y, width, height };
}

function boxesOverlap(a: PixelBox, b: PixelBox): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function cropRgba(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  box: PixelBox
): { data: Uint8ClampedArray; x: number; y: number; width: number; height: number } | null {
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(imgW, Math.ceil(box.x + box.width));
  const y1 = Math.min(imgH, Math.ceil(box.y + box.height));
  const cw = x1 - x0;
  const ch = y1 - y0;
  if (cw < 16 || ch < 16) return null;

  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let r = 0; r < ch; r++) {
    const srcStart = ((y0 + r) * imgW + x0) * 4;
    out.set(rgba.subarray(srcStart, srcStart + cw * 4), r * cw * 4);
  }
  return { data: out, x: x0, y: y0, width: cw, height: ch };
}

function isReasonableEyeBox(eye: PixelBox, subject: PixelBox | null, imgW: number, imgH: number): boolean {
  const imgArea = Math.max(1, imgW * imgH);
  const eyeArea = eye.width * eye.height;
  // An eye should never cover > 18% of the entire frame
  if (eyeArea / imgArea > 0.18) return false;
  if (subject) {
    const subjArea = Math.max(1, subject.width * subject.height);
    // Must overlap the subject and be smaller than 45% of the subject box
    if (!boxesOverlap(eye, subject)) return false;
    if (eyeArea / subjArea > 0.45) return false;
  }
  return true;
}

/**
 * 2-Pass Coarse-to-Fine ML Subject & Eye Localization using OWL-ViT:
 * - Pass 1 locates the primary subject (bird/animal/person), head/face, and any large eye on the full frame.
 * - Pass 2 crops the localized subject/head ROI at full 1280px resolution and pinpoints small eyes
 *   (essential for telephoto wildlife where a bird's eye is only 12–30px wide in the full frame!).
 */
async function locateSubjectAndEyesWithOwl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  category: SubjectCategory,
  speciesFamily: string | null
): Promise<{ subjectBox: PixelBox | null; eyeBoxes: PixelBox[] }> {
  await ensureOwlDetector();
  const fullRaw = new RawImage(rgba, width, height, 4).rgb();

  let pass1Labels: string[];
  let eyeLabels: Set<string>;
  let headLabels: Set<string>;
  let bodyLabels: Set<string>;

  if (category === "birds") {
    const fam = speciesFamily?.trim().toLowerCase();
    pass1Labels = fam && fam !== "bird"
      ? ["bird", fam, "bird head", "bird eye"]
      : ["bird", "bird head", "bird eye"];
    eyeLabels = new Set(["bird eye", "eye"]);
    headLabels = new Set(["bird head"]);
    bodyLabels = new Set(["bird", ...(fam ? [fam] : [])]);
  } else if (category === "animals") {
    const fam = speciesFamily?.trim().toLowerCase();
    pass1Labels = fam && fam !== "animal"
      ? ["animal", fam, "animal face", "animal eye"]
      : ["animal", "animal face", "animal eye"];
    eyeLabels = new Set(["animal eye", "eye"]);
    headLabels = new Set(["animal face"]);
    bodyLabels = new Set(["animal", ...(fam ? [fam] : [])]);
  } else {
    pass1Labels = ["person", "human face", "human eye"];
    eyeLabels = new Set(["human eye", "eye"]);
    headLabels = new Set(["human face"]);
    bodyLabels = new Set(["person"]);
  }

  const dets1 = await runOwlDetection(fullRaw, pass1Labels, {
    threshold: 0.11,
    percentage: true,
  });

  // Pick the primary (highest confidence, favoring prominent foreground subject) body & head boxes
  let bestBody: { box: PixelBox; score: number } | null = null;
  let bestHead: { box: PixelBox; score: number } | null = null;
  const pass1Eyes: Array<{ box: PixelBox; score: number }> = [];

  for (const d of dets1) {
    const px = normalizedDetToPixelBox(d, 0, 0, width, height);
    if (!px) continue;
    const areaFrac = (px.width * px.height) / Math.max(1, width * height);
    if (bodyLabels.has(d.label)) {
      const weighted = d.score * (0.65 + 0.35 * Math.min(1, areaFrac * 4));
      if (!bestBody || weighted > bestBody.score) {
        bestBody = { box: px, score: weighted };
      }
    } else if (headLabels.has(d.label)) {
      if (!bestHead || d.score > bestHead.score) {
        bestHead = { box: px, score: d.score };
      }
    } else if (eyeLabels.has(d.label)) {
      pass1Eyes.push({ box: px, score: d.score });
    }
  }

  const subjectBox = bestBody?.box ?? bestHead?.box ?? null;
  const eyeBoxes: PixelBox[] = [];

  for (const e of pass1Eyes) {
    if (e.score >= 0.18 && isReasonableEyeBox(e.box, subjectBox, width, height)) {
      eyeBoxes.push(e.box);
    }
  }

  // Pass 2 (Zoomed-in ROI eye localization): if we have a head or subject box and no strong Pass-1 eye yet
  const zoomTarget = bestHead?.box ?? bestBody?.box ?? null;
  if (zoomTarget && eyeBoxes.length === 0) {
    const padX = Math.round(zoomTarget.width * 0.15);
    const padY = Math.round(zoomTarget.height * 0.15);
    const crop = cropRgba(rgba, width, height, {
      x: zoomTarget.x - padX,
      y: zoomTarget.y - padY,
      width: zoomTarget.width + padX * 2,
      height: zoomTarget.height + padY * 2,
    });

    if (crop) {
      const cropRaw = new RawImage(crop.data, crop.width, crop.height, 4).rgb();
      const pass2Labels =
        category === "birds"
          ? ["bird eye", "eye"]
          : category === "animals"
          ? ["animal eye", "eye"]
          : ["human eye", "eye"];

      const dets2 = await runOwlDetection(cropRaw, pass2Labels, {
        threshold: 0.13,
        percentage: true,
      });

      for (const d of dets2.slice(0, 3)) {
        const px = normalizedDetToPixelBox(d, crop.x, crop.y, crop.width, crop.height);
        if (!px) continue;
        // Slightly pad very tight eye boxes so eyelid & catchlight edges are fully captured
        const padE = Math.max(4, Math.round(Math.max(px.width, px.height) * 0.25));
        const padded: PixelBox = {
          x: Math.max(0, px.x - padE),
          y: Math.max(0, px.y - padE),
          width: Math.min(width - Math.max(0, px.x - padE), px.width + padE * 2),
          height: Math.min(height - Math.max(0, px.y - padE), px.height + padE * 2),
        };
        if (isReasonableEyeBox(padded, subjectBox ?? zoomTarget, width, height)) {
          eyeBoxes.push(padded);
        }
      }
    }
  }

  return { subjectBox, eyeBoxes };
}

// ----------------------------------------------------------------------------
// 3. High-Resolution Image Decode & Request Dispatch
// ----------------------------------------------------------------------------

async function decodeToRgba(
  payload:
    | { kind: "jpeg"; buffer: ArrayBuffer }
    | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  if (payload.kind === "rgba") {
    return {
      data: new Uint8ClampedArray(payload.buffer),
      width: payload.width,
      height: payload.height,
    };
  }

  const blob = new Blob([payload.buffer], { type: "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  try {
    const maxEdge = 1280;
    const scale = Math.min(1, maxEdge / Math.max(1, bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("OffscreenCanvas 2D context unavailable");
    ctx.drawImage(bitmap, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);
    return { data: imageData.data, width: w, height: h };
  } finally {
    bitmap.close();
  }
}

async function evaluateAsset(
  requestId: string,
  subjectCategory: SubjectCategory | null,
  speciesFamily: string | null,
  faceModelBaseUrl: string,
  payload:
    | { kind: "jpeg"; buffer: ArrayBuffer }
    | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
) {
  const t0 = performance.now();
  const { data: rgba, width, height } = await decodeToRgba(payload);

  let subjectBox: PixelBox | null = null;
  let eyeBoxes: PixelBox[] = [];

  if (subjectCategory === "people") {
    const human = await locateHumanFaceAndEyes(rgba, width, height, faceModelBaseUrl);
    subjectBox = human.subjectBox;
    eyeBoxes = human.eyeBoxes;
    // Fallback to open-vocabulary detector for side-profiles or distant people
    if (!subjectBox && eyeBoxes.length === 0) {
      try {
        const fallback = await locateSubjectAndEyesWithOwl(rgba, width, height, "people", null);
        subjectBox = fallback.subjectBox;
        eyeBoxes = fallback.eyeBoxes;
      } catch {
        // Gracefully evaluate overall portrait sharpness if OWL-ViT is unavailable offline
      }
    }
  } else if (subjectCategory === "birds" || subjectCategory === "animals") {
    try {
      const located = await locateSubjectAndEyesWithOwl(
        rgba,
        width,
        height,
        subjectCategory,
        speciesFamily
      );
      subjectBox = located.subjectBox;
      eyeBoxes = located.eyeBoxes;
    } catch {
      // Fall back to center-weighted subject sharpness rather than failing the photo
    }
  }

  const evaluation = classifyImageQuality({
    subjectCategory,
    rgba,
    width,
    height,
    subjectBox,
    eyeBoxes,
  });

  post({
    type: "result",
    requestId,
    evaluation,
    elapsedMs: Math.round(performance.now() - t0),
  });
}

self.onmessage = async (event: MessageEvent<QualityWorkerInbound>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      if (msg.needObjectDetector) {
        await ensureOwlDetector();
      } else {
        await ensureFaceLandmarkModels(msg.faceModelBaseUrl);
        post({ type: "ready", backend: "wasm" });
      }
    } else if (msg.type === "evaluate") {
      await evaluateAsset(
        msg.requestId,
        msg.subjectCategory,
        msg.speciesFamily,
        msg.faceModelBaseUrl,
        msg.payload
      );
    }
  } catch (err) {
    post({
      type: "error",
      requestId: msg.type === "evaluate" ? msg.requestId : undefined,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
