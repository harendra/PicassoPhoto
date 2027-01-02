/// <reference lib="webworker" />

import {
  AutoProcessor,
  AutoTokenizer,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  env,
  RawImage,
} from "@huggingface/transformers";
import type { SubjectCategory } from "../types";

export const SUBJECT_ML_MODEL_ID = "Xenova/clip-vit-base-patch32";

/**
 * Curated multi-prompt CLIP zero-shot ensemble per category.
 * Averaging multiple descriptive photographic prompts in normalized embedding space
 * significantly boosts accuracy and cleanly separates Birds from non-bird Animals.
 */
const CATEGORY_PROMPTS: Record<SubjectCategory, string[]> = {
  birds: [
    "a wildlife photograph of a bird",
    "a photo of a bird flying or perched in nature",
    "a close-up photograph of an owl, eagle, hawk, duck, heron, or songbird",
    "a nature photo of a feathered bird with wings and beak",
  ],
  animals: [
    "a wildlife photograph of a wild mammal or land animal, not a bird",
    "a photo of a dog, cat, horse, deer, bear, fox, lion, or elephant",
    "a photograph of a furry mammal, pet, reptile, insect, or marine animal",
    "a nature photo of a four-legged animal in the wild or at home",
  ],
  people: [
    "a portrait photograph of a person or human face",
    "a candid photo of people, family, friends, or a crowd",
    "a photograph of a man, woman, or child smiling or posing",
    "a lifestyle, event, or street photograph featuring people",
  ],
  landscape: [
    "a scenic landscape photograph of mountains, valleys, forests, or coastline",
    "a nature landscape photo of sunset, sunrise, sky, lakes, rivers, or ocean",
    "a wide-angle outdoor view of scenery, nature, snow, canal, or cityscape with no people or animals",
    "a travel landscape photograph of natural terrain, waterfalls, desert, or architecture",
  ],
};

const ORDERED_CATEGORIES: SubjectCategory[] = ["birds", "animals", "people", "landscape"];
// OpenAI CLIP trained temperature scale: exp(4.6052) ~= 100.0
const CLIP_LOGIT_SCALE = 100.0;

export type WorkerInboundMessage =
  | { type: "init" }
  | {
      type: "classify";
      requestId: string;
      payload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number };
    };

export type WorkerOutboundMessage =
  | {
      type: "model-progress";
      phase: "downloading" | "loading";
      percent: number;
      file: string;
    }
  | {
      type: "ready";
      backend: "webgpu" | "wasm";
      modelId: string;
    }
  | {
      type: "result";
      requestId: string;
      category: SubjectCategory;
      confidence: number;
      scores: Record<SubjectCategory, number>;
      elapsedMs: number;
    }
  | {
      type: "error";
      requestId?: string;
      message: string;
    };

// Configure Transformers.js for local cached ONNX execution inside Tauri WebView2 / Browser Web Worker
env.allowLocalModels = false;
env.allowRemoteModels = true;
env.useBrowserCache = true;
if (env.backends?.onnx?.wasm) {
  // Without COOP/COEP headers, SharedArrayBuffer is disabled -> lock to 1 SIMD thread cleanly
  if (!self.crossOriginIsolated) {
    env.backends.onnx.wasm.numThreads = 1;
  }
}

interface LoadedEngine {
  backend: "webgpu" | "wasm";
  processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
  visionModel: Awaited<ReturnType<typeof CLIPVisionModelWithProjection.from_pretrained>>;
  categoryCentroids: Record<SubjectCategory, Float32Array>;
}

let enginePromise: Promise<LoadedEngine> | null = null;
let loadedEngine: LoadedEngine | null = null;

function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function post(msg: WorkerOutboundMessage) {
  self.postMessage(msg);
}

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

async function initEngineOnDevice(
  device: "webgpu" | "wasm",
  onProgress: (info: { status?: string; file?: string; loaded?: number; total?: number; progress?: number }) => void
): Promise<LoadedEngine> {
  // 1. Load tokenizer + text encoder ONCE to precompute the 4 category centroid embeddings
  const tokenizer = await AutoTokenizer.from_pretrained(SUBJECT_ML_MODEL_ID, {
    progress_callback: onProgress,
  });
  const textModel = await CLIPTextModelWithProjection.from_pretrained(SUBJECT_ML_MODEL_ID, {
    dtype: "q8",
    device,
    progress_callback: onProgress,
  });

  const allPrompts: string[] = [];
  const promptCategoryMap: SubjectCategory[] = [];
  for (const cat of ORDERED_CATEGORIES) {
    for (const prompt of CATEGORY_PROMPTS[cat]) {
      allPrompts.push(prompt);
      promptCategoryMap.push(cat);
    }
  }

  const textInputs = tokenizer(allPrompts, { padding: true, truncation: true });
  const textOut = await textModel(textInputs);
  const textEmbeds = textOut.text_embeds as { data: Float32Array; dims: number[]; dispose?: () => void };
  const embedDim = textEmbeds.dims[textEmbeds.dims.length - 1] || 512;

  const sums: Record<SubjectCategory, Float32Array> = {
    birds: new Float32Array(embedDim),
    animals: new Float32Array(embedDim),
    people: new Float32Array(embedDim),
    landscape: new Float32Array(embedDim),
  };

  for (let i = 0; i < allPrompts.length; i++) {
    const slice = textEmbeds.data.subarray(i * embedDim, (i + 1) * embedDim);
    const normed = l2Normalize(slice);
    const target = sums[promptCategoryMap[i]];
    for (let j = 0; j < embedDim; j++) {
      target[j] += normed[j];
    }
  }

  const categoryCentroids: Record<SubjectCategory, Float32Array> = {
    birds: l2Normalize(sums.birds),
    animals: l2Normalize(sums.animals),
    people: l2Normalize(sums.people),
    landscape: l2Normalize(sums.landscape),
  };

  // Free text encoder immediately — only the 8 KB centroids & vision model stay in memory!
  textEmbeds.dispose?.();
  await (textModel as unknown as { dispose?: () => Promise<void> }).dispose?.();

  // 2. Load image processor + CLIP vision encoder
  const processor = await AutoProcessor.from_pretrained(SUBJECT_ML_MODEL_ID, {
    progress_callback: onProgress,
  });
  const visionModel = await CLIPVisionModelWithProjection.from_pretrained(SUBJECT_ML_MODEL_ID, {
    dtype: "q8",
    device,
    progress_callback: onProgress,
  });

  return {
    backend: device,
    processor,
    visionModel,
    categoryCentroids,
  };
}

async function ensureEngine(): Promise<LoadedEngine> {
  if (loadedEngine) return loadedEngine;
  if (enginePromise) return enginePromise;

  enginePromise = (async () => {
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
          file: file.split("/").pop() || "CLIP ViT-B/32",
        });
      }
    };

    post({
      type: "model-progress",
      phase: "loading",
      percent: 0,
      file: "Initializing CLIP ViT-B/32...",
    });

    const preferWebGpu = await hasUsableWebGpu();
    let engine: LoadedEngine;
    if (preferWebGpu) {
      try {
        engine = await initEngineOnDevice("webgpu", onProgress);
      } catch {
        // Automatic fallback to universal WASM SIMD backend if WebGPU shader/driver fails
        engine = await initEngineOnDevice("wasm", onProgress);
      }
    } else {
      engine = await initEngineOnDevice("wasm", onProgress);
    }

    loadedEngine = engine;
    post({
      type: "ready",
      backend: engine.backend,
      modelId: SUBJECT_ML_MODEL_ID,
    });
    return engine;
  })().catch((err) => {
    enginePromise = null;
    throw err;
  });

  return enginePromise;
}

async function decodeToRawImage(
  payload:
    | { kind: "jpeg"; buffer: ArrayBuffer }
    | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
): Promise<RawImage> {
  if (payload.kind === "rgba") {
    return new RawImage(
      new Uint8ClampedArray(payload.buffer),
      payload.width,
      payload.height,
      4
    ).rgb();
  }

  const blob = new Blob([payload.buffer], { type: "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  try {
    // Downscale directly to <= 256px on OffscreenCanvas for minimal memory & fast CLIP preprocessing
    const maxSide = 256;
    const scale = Math.min(1, maxSide / Math.max(1, bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("OffscreenCanvas 2D context unavailable");
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    return RawImage.fromCanvas(canvas).rgb();
  } finally {
    bitmap.close();
  }
}

async function classifySample(
  requestId: string,
  payload:
    | { kind: "jpeg"; buffer: ArrayBuffer }
    | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
) {
  const t0 = performance.now();
  const engine = await ensureEngine();
  const rawImg = await decodeToRawImage(payload);
  const imageInputs = await engine.processor(rawImg);
  const visionOut = await engine.visionModel(imageInputs);
  const imgEmbeds = visionOut.image_embeds as { data: Float32Array; dispose?: () => void };

  try {
    const imgVec = l2Normalize(imgEmbeds.data);
    const logits: number[] = ORDERED_CATEGORIES.map(
      (cat) => dotProduct(imgVec, engine.categoryCentroids[cat]) * CLIP_LOGIT_SCALE
    );

    // Numerically stable softmax
    const maxLogit = Math.max(...logits);
    const exps = logits.map((l) => Math.exp(l - maxLogit));
    const expSum = exps.reduce((a, b) => a + b, 0) || 1;
    const probs = exps.map((e) => e / expSum);

    const scores: Record<SubjectCategory, number> = {
      birds: probs[0],
      animals: probs[1],
      people: probs[2],
      landscape: probs[3],
    };

    let bestIdx = 0;
    for (let i = 1; i < probs.length; i++) {
      if (probs[i] > probs[bestIdx]) bestIdx = i;
    }

    post({
      type: "result",
      requestId,
      category: ORDERED_CATEGORIES[bestIdx],
      confidence: probs[bestIdx],
      scores,
      elapsedMs: Math.round(performance.now() - t0),
    });
  } finally {
    imgEmbeds.dispose?.();
    const pixelValues = (imageInputs as Record<string, { dispose?: () => void } | undefined>)?.pixel_values;
    pixelValues?.dispose?.();
  }
}

self.onmessage = async (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      await ensureEngine();
    } else if (msg.type === "classify") {
      await classifySample(msg.requestId, msg.payload);
    }
  } catch (err) {
    post({
      type: "error",
      requestId: msg.type === "classify" ? msg.requestId : undefined,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
