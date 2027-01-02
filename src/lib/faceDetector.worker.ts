/// <reference lib="webworker" />

import * as faceapi from "@vladmandic/face-api";
import type { DetectedFaceInput } from "../types";
import { computeFaceSharpnessScore, computePortraitCropRect } from "./faceUtils";

const CDN_MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model";
const MIN_FACE_CONFIDENCE = 0.52;
const MIN_FACE_PX = 22;
const AVATAR_SIZE = 192;

export type FaceWorkerInbound =
  | { type: "init"; modelBaseUrl: string }
  | {
      type: "detect";
      requestId: string;
      modelBaseUrl: string;
      payload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number };
    };

export type FaceWorkerOutbound =
  | { type: "status"; phase: "loading"; message: string }
  | { type: "ready"; backend: string }
  | { type: "result"; requestId: string; faces: DetectedFaceInput[]; elapsedMs: number }
  | { type: "error"; requestId?: string; message: string };

function post(msg: FaceWorkerOutbound) {
  self.postMessage(msg);
}

// Configure @vladmandic/face-api cleanly for a DOM-less Web Worker using OffscreenCanvas
let envConfigured = false;
function configureWorkerEnv() {
  if (envConfigured) return;
  envConfigured = true;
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
    createCanvasElement: () =>
      (new OffscreenCanvas(1, 1) as unknown) as HTMLCanvasElement,
    createImageElement: () => {
      throw new Error("HTMLImageElement is not available inside Web Worker");
    },
    createVideoElement: () => {
      throw new Error("HTMLVideoElement is not available inside Web Worker");
    },
    fetch: (url: string, init?: RequestInit) => self.fetch(url, init),
    readFile: () => {
      throw new Error("Filesystem readFile not available in Web Worker");
    },
  });
}

let initPromise: Promise<string> | null = null;
let activeBackend: string | null = null;

async function initTfBackend(): Promise<string> {
  const tf = faceapi.tf as unknown as {
    setBackend: (name: string) => Promise<boolean>;
    ready: () => Promise<void>;
    getBackend: () => string;
  };
  for (const candidate of ["webgl", "cpu"]) {
    try {
      const ok = await tf.setBackend(candidate);
      if (ok) {
        await tf.ready();
        return tf.getBackend() || candidate;
      }
    } catch {
      // Try next backend
    }
  }
  await tf.ready();
  return tf.getBackend() || "cpu";
}

async function loadWeightsFrom(uri: string): Promise<void> {
  await Promise.all([
    faceapi.nets.ssdMobilenetv1.loadFromUri(uri),
    faceapi.nets.faceLandmark68Net.loadFromUri(uri),
    faceapi.nets.faceRecognitionNet.loadFromUri(uri),
  ]);
}

async function ensureModelsLoaded(modelBaseUrl: string): Promise<string> {
  if (activeBackend) return activeBackend;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    configureWorkerEnv();
    post({ type: "status", phase: "loading", message: "Face detection in progress" });
    const backend = await initTfBackend();

    const localUri = modelBaseUrl.replace(/\/+$/, "");
    try {
      await loadWeightsFrom(localUri);
    } catch {
      post({ type: "status", phase: "loading", message: "Face detection in progress" });
      await loadWeightsFrom(CDN_MODEL_URL);
    }

    activeBackend = backend;
    post({ type: "ready", backend });
    return backend;
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${blob.type || "image/jpeg"};base64,${btoa(binary)}`;
}

async function decodeToCanvas(
  payload:
    | { kind: "jpeg"; buffer: ArrayBuffer }
    | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
): Promise<{ canvas: OffscreenCanvas; rgba: Uint8ClampedArray; width: number; height: number }> {
  if (payload.kind === "rgba") {
    const { width, height } = payload;
    const rgba = new Uint8ClampedArray(payload.buffer);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("OffscreenCanvas 2D context unavailable");
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
    return { canvas, rgba, width, height };
  }

  const blob = new Blob([payload.buffer], { type: "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  try {
    const maxEdge = 960;
    const scale = Math.min(1, maxEdge / Math.max(1, bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("OffscreenCanvas 2D context unavailable");
    ctx.drawImage(bitmap, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return { canvas, rgba: imgData.data, width, height };
  } finally {
    bitmap.close();
  }
}

async function cropPortraitAvatarDataUrl(
  sourceCanvas: OffscreenCanvas,
  imgWidth: number,
  imgHeight: number,
  box: { x: number; y: number; width: number; height: number }
): Promise<string> {
  const rect = computePortraitCropRect(imgWidth, imgHeight, box);
  const out = new OffscreenCanvas(AVATAR_SIZE, AVATAR_SIZE);
  const ctx = out.getContext("2d");
  if (!ctx) return "";
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    sourceCanvas,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    0,
    0,
    AVATAR_SIZE,
    AVATAR_SIZE
  );
  const blob = await out.convertToBlob({ type: "image/jpeg", quality: 0.88 });
  return blobToDataUrl(blob);
}

async function detectFaces(
  requestId: string,
  modelBaseUrl: string,
  payload:
    | { kind: "jpeg"; buffer: ArrayBuffer }
    | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
) {
  const t0 = performance.now();
  await ensureModelsLoaded(modelBaseUrl);

  const { canvas, rgba, width, height } = await decodeToCanvas(payload);

  // Convert RGBA -> packed RGB Uint8Array -> Tensor3D [height, width, 3] for pure tensor face-api inference
  const pixelCount = width * height;
  const rgb = new Uint8Array(pixelCount * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }

  const tensor = faceapi.tf.tensor3d(rgb, [height, width, 3], "int32");
  try {
    const options = new faceapi.SsdMobilenetv1Options({
      minConfidence: MIN_FACE_CONFIDENCE,
      maxResults: 12,
    });
    const rawDetections = await faceapi
      .detectAllFaces(tensor as unknown as faceapi.TNetInput, options)
      .withFaceLandmarks()
      .withFaceDescriptors();

    const faces: DetectedFaceInput[] = [];
    for (const det of rawDetections) {
      const box = det.detection.box;
      if (box.width < MIN_FACE_PX || box.height < MIN_FACE_PX) continue;

      const confidence = Number(det.detection.score.toFixed(4));
      const sharpness = computeFaceSharpnessScore(rgba, width, height, box, confidence);
      const faceCropDataUrl = await cropPortraitAvatarDataUrl(canvas, width, height, box);

      faces.push({
        bbox: {
          x: Number((box.x / width).toFixed(4)),
          y: Number((box.y / height).toFixed(4)),
          width: Number((box.width / width).toFixed(4)),
          height: Number((box.height / height).toFixed(4)),
        },
        descriptor: Array.from(det.descriptor),
        sharpness,
        confidence,
        faceCropDataUrl,
      });
    }

    faces.sort((a, b) => b.sharpness - a.sharpness);
    post({
      type: "result",
      requestId,
      faces,
      elapsedMs: Math.round(performance.now() - t0),
    });
  } finally {
    tensor.dispose();
  }
}

self.onmessage = async (event: MessageEvent<FaceWorkerInbound>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      await ensureModelsLoaded(msg.modelBaseUrl);
    } else if (msg.type === "detect") {
      await detectFaces(msg.requestId, msg.modelBaseUrl, msg.payload);
    }
  } catch (err) {
    post({
      type: "error",
      requestId: msg.type === "detect" ? msg.requestId : undefined,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
