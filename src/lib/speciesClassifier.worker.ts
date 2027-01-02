/// <reference lib="webworker" />

import {
  AutoProcessor,
  AutoTokenizer,
  env,
  RawImage,
  SiglipTextModel,
  SiglipVisionModel,
} from "@huggingface/transformers";
import type { BioRegion } from "./speciesGeography";
import {
  buildSpeciesPrompts,
  decideSpeciesOrFamily,
  WILDLIFE_FAMILIES,
  WILDLIFE_SPECIES,
} from "./speciesTaxonomy";
import type {
  FamilyEntry,
  SpeciesDecision,
  SpeciesEntry,
  WildlifeCategory,
} from "./speciesTaxonomy";

export const SPECIES_ML_MODEL_ID = "Xenova/siglip-base-patch16-256";

export type SpeciesWorkerInbound =
  | { type: "init" }
  | {
      type: "identify";
      requestId: string;
      category: WildlifeCategory;
      geoRegion: BioRegion | null;
      payload:
        | { kind: "jpeg"; buffer: ArrayBuffer }
        | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number };
    };

export type SpeciesWorkerOutbound =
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
      decision: SpeciesDecision | null;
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

interface LoadedSpeciesEngine {
  backend: "webgpu" | "wasm";
  processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
  visionModel: Awaited<ReturnType<typeof SiglipVisionModel.from_pretrained>>;
  familyCentroids: Record<WildlifeCategory, Array<{ entry: FamilyEntry; vec: Float32Array }>>;
  speciesCentroids: Record<WildlifeCategory, Array<{ entry: SpeciesEntry; vec: Float32Array }>>;
}

let enginePromise: Promise<LoadedSpeciesEngine> | null = null;
let loadedEngine: LoadedSpeciesEngine | null = null;

function post(msg: SpeciesWorkerOutbound) {
  self.postMessage(msg);
}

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

async function encodePromptGroups(
  tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>,
  textModel: Awaited<ReturnType<typeof SiglipTextModel.from_pretrained>>,
  promptGroups: string[][]
): Promise<Float32Array[]> {
  const flatPrompts: string[] = [];
  const groupIndices: number[] = [];
  for (let g = 0; g < promptGroups.length; g++) {
    for (const p of promptGroups[g]) {
      flatPrompts.push(p);
      groupIndices.push(g);
    }
  }

  let embedDim = 768;
  const sums: Array<Float32Array | null> = new Array(promptGroups.length).fill(null);

  // Batch prompts cleanly in chunks of 32 to keep peak WASM/WebGPU memory low
  const BATCH_SIZE = 32;
  for (let start = 0; start < flatPrompts.length; start += BATCH_SIZE) {
    const chunk = flatPrompts.slice(start, start + BATCH_SIZE);
    // SigLIP requires padding: 'max_length' to match training distribution
    const textInputs = tokenizer(chunk, { padding: "max_length", truncation: true });
    const out = await textModel(textInputs);
    const pooler = (out.pooler_output ?? out.text_embeds) as {
      data: Float32Array;
      dims: number[];
      dispose?: () => void;
    };
    embedDim = pooler.dims[pooler.dims.length - 1] || embedDim;

    for (let i = 0; i < chunk.length; i++) {
      const gIdx = groupIndices[start + i];
      const slice = pooler.data.subarray(i * embedDim, (i + 1) * embedDim);
      const normed = l2Normalize(slice);
      let acc = sums[gIdx];
      if (!acc) {
        acc = new Float32Array(embedDim);
        sums[gIdx] = acc;
      }
      for (let j = 0; j < embedDim; j++) {
        acc[j] += normed[j];
      }
    }

    pooler.dispose?.();
    const inputIds = (textInputs as Record<string, { dispose?: () => void } | undefined>)?.input_ids;
    inputIds?.dispose?.();
  }

  return sums.map((acc) => l2Normalize(acc ?? new Float32Array(embedDim)));
}

async function initEngineOnDevice(
  device: "webgpu" | "wasm",
  onProgress: (info: { status?: string; file?: string; loaded?: number; total?: number; progress?: number }) => void
): Promise<LoadedSpeciesEngine> {
  // 1. Load tokenizer & SigLIP text encoder ONCE to precompute family + species taxonomic centroids
  const tokenizer = await AutoTokenizer.from_pretrained(SPECIES_ML_MODEL_ID, {
    progress_callback: onProgress,
  });
  const textModel = await SiglipTextModel.from_pretrained(SPECIES_ML_MODEL_ID, {
    dtype: "q8",
    device,
    progress_callback: onProgress,
  });

  const familyVecs = await encodePromptGroups(
    tokenizer,
    textModel,
    WILDLIFE_FAMILIES.map((f) => f.prompts)
  );
  const speciesVecs = await encodePromptGroups(
    tokenizer,
    textModel,
    WILDLIFE_SPECIES.map((s) => buildSpeciesPrompts(s))
  );

  // Immediately dispose the text encoder — only ~1 MB of precomputed centroids & vision encoder stay in memory!
  await (textModel as unknown as { dispose?: () => Promise<void> }).dispose?.();

  const familyCentroids: Record<WildlifeCategory, Array<{ entry: FamilyEntry; vec: Float32Array }>> = {
    birds: [],
    animals: [],
  };
  for (let i = 0; i < WILDLIFE_FAMILIES.length; i++) {
    const entry = WILDLIFE_FAMILIES[i];
    familyCentroids[entry.category].push({ entry, vec: familyVecs[i] });
  }

  const speciesCentroids: Record<WildlifeCategory, Array<{ entry: SpeciesEntry; vec: Float32Array }>> = {
    birds: [],
    animals: [],
  };
  for (let i = 0; i < WILDLIFE_SPECIES.length; i++) {
    const entry = WILDLIFE_SPECIES[i];
    speciesCentroids[entry.category].push({ entry, vec: speciesVecs[i] });
  }

  // 2. Load image processor & SigLIP vision encoder
  const processor = await AutoProcessor.from_pretrained(SPECIES_ML_MODEL_ID, {
    progress_callback: onProgress,
  });
  const visionModel = await SiglipVisionModel.from_pretrained(SPECIES_ML_MODEL_ID, {
    dtype: "q8",
    device,
    progress_callback: onProgress,
  });

  return {
    backend: device,
    processor,
    visionModel,
    familyCentroids,
    speciesCentroids,
  };
}

async function ensureEngine(): Promise<LoadedSpeciesEngine> {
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
        });
      }
    };

    post({ type: "model-progress", phase: "loading", percent: 0 });

    const preferWebGpu = await hasUsableWebGpu();
    let engine: LoadedSpeciesEngine;
    if (preferWebGpu) {
      try {
        engine = await initEngineOnDevice("webgpu", onProgress);
      } catch {
        engine = await initEngineOnDevice("wasm", onProgress);
      }
    } else {
      engine = await initEngineOnDevice("wasm", onProgress);
    }

    loadedEngine = engine;
    post({ type: "ready", backend: engine.backend });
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
    // Keep up to 384px so SigLIP's 256px processor retains fine feather/fur detail
    const maxSide = 384;
    const scale = Math.min(1, maxSide / Math.max(1, bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("OffscreenCanvas 2D context unavailable");
    ctx.drawImage(bitmap, 0, 0, w, h);
    return RawImage.fromCanvas(canvas).rgb();
  } finally {
    bitmap.close();
  }
}

async function identifySample(
  requestId: string,
  category: WildlifeCategory,
  geoRegion: BioRegion | null,
  payload:
    | { kind: "jpeg"; buffer: ArrayBuffer }
    | { kind: "rgba"; buffer: ArrayBuffer; width: number; height: number }
) {
  const t0 = performance.now();
  const engine = await ensureEngine();
  const rawImg = await decodeToRawImage(payload);
  const imageInputs = await engine.processor(rawImg);
  const visionOut = await engine.visionModel(imageInputs);
  const pooler = (visionOut.pooler_output ?? visionOut.image_embeds) as {
    data: Float32Array;
    dispose?: () => void;
  };

  try {
    const imgVec = l2Normalize(pooler.data);

    const familyCosScores: Record<string, number> = {};
    for (const f of engine.familyCentroids[category]) {
      familyCosScores[f.entry.label] = dotProduct(imgVec, f.vec);
    }

    const speciesCosScores = engine.speciesCentroids[category].map((s) => ({
      entry: s.entry,
      cos: dotProduct(imgVec, s.vec),
    }));

    const decision = decideSpeciesOrFamily({
      category,
      familyCosScores,
      speciesCosScores,
      geoRegion,
    });

    post({
      type: "result",
      requestId,
      decision,
      elapsedMs: Math.round(performance.now() - t0),
    });
  } finally {
    pooler.dispose?.();
    const pixelValues = (imageInputs as Record<string, { dispose?: () => void } | undefined>)?.pixel_values;
    pixelValues?.dispose?.();
  }
}

self.onmessage = async (event: MessageEvent<SpeciesWorkerInbound>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      await ensureEngine();
    } else if (msg.type === "identify") {
      await identifySample(msg.requestId, msg.category, msg.geoRegion, msg.payload);
    }
  } catch (err) {
    post({
      type: "error",
      requestId: msg.type === "identify" ? msg.requestId : undefined,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
