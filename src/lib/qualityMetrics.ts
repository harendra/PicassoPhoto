import type { SubjectCategory } from "../types";

export interface PixelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RegionFocusMetrics {
  /** Calibrated focus sharpness score in [0, 100] */
  focusScore: number;
  /** Optical edge steepness / blur-kernel sharpness in [0, 1] */
  edgeSteepness: number;
  /** Ratio of top-15% edge energy to mean gradient (distinguishes real edges from flat ISO noise) */
  structureRatio: number;
  /** Robust local luminance range (p95 - p05) */
  contrastRange: number;
  /** Whether the region contains meaningful visual structure rather than flat sky/bokeh */
  hasTexture: boolean;
}

export interface SubjectGridMetrics {
  subjectFocusScore: number;
  inFocusFraction: number;
  sharpFraction: number;
  structuredTiles: number;
}

export interface QualityEvaluationResult {
  tier: "hi" | "mid" | "low";
  qualityScore: number;
  eyeFocusScore: number | null;
  subjectFocusScore: number;
  reason: string;
  eyeDetected: boolean;
  subjectDetected: boolean;
}

function clampBox(box: PixelBox, imgW: number, imgH: number): PixelBox | null {
  const x0 = Math.max(0, Math.min(imgW - 1, Math.floor(box.x)));
  const y0 = Math.max(0, Math.min(imgH - 1, Math.floor(box.y)));
  const x1 = Math.max(x0, Math.min(imgW, Math.ceil(box.x + box.width)));
  const y1 = Math.max(y0, Math.min(imgH, Math.ceil(box.y + box.height)));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 6 || h < 6) return null;
  return { x: x0, y: y0, width: w, height: h };
}

/**
 * Extract grayscale luminance patch for a box, downsampling cleanly with area averaging
 * ONLY when larger than `maxSide` so small eye patches retain 100% native resolution.
 */
function extractGrayPatch(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  rawBox: PixelBox,
  maxSide: number
): { gray: Float32Array; w: number; h: number } | null {
  const box = clampBox(rawBox, imgW, imgH);
  if (!box) return null;

  const scale = Math.min(1, maxSide / Math.max(box.width, box.height));
  const w = Math.max(6, Math.round(box.width * scale));
  const h = Math.max(6, Math.round(box.height * scale));
  const gray = new Float32Array(w * h);

  if (w === box.width && h === box.height) {
    for (let r = 0; r < h; r++) {
      const srcRow = (box.y + r) * imgW + box.x;
      const dstRow = r * w;
      for (let c = 0; c < w; c++) {
        const p = (srcRow + c) * 4;
        gray[dstRow + c] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      }
    }
    return { gray, w, h };
  }

  const sx = box.width / w;
  const sy = box.height / h;
  for (let r = 0; r < h; r++) {
    const sy0 = Math.floor(box.y + r * sy);
    const sy1 = Math.min(imgH, Math.max(sy0 + 1, Math.ceil(box.y + (r + 1) * sy)));
    const dstRow = r * w;
    for (let c = 0; c < w; c++) {
      const sx0 = Math.floor(box.x + c * sx);
      const sx1 = Math.min(imgW, Math.max(sx0 + 1, Math.ceil(box.x + (c + 1) * sx)));
      let sum = 0;
      let cnt = 0;
      for (let yy = sy0; yy < sy1; yy++) {
        const rowOff = yy * imgW;
        for (let xx = sx0; xx < sx1; xx++) {
          const p = (rowOff + xx) * 4;
          sum += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
          cnt++;
        }
      }
      gray[dstRow + c] = cnt > 0 ? sum / cnt : 0;
    }
  }
  return { gray, w, h };
}

function topFractionMean(arr: Float32Array, count: number, frac: number): number {
  if (count <= 0) return 0;
  const copy = Float32Array.from(arr.subarray(0, count));
  copy.sort();
  const take = Math.max(1, Math.round(count * frac));
  let sum = 0;
  for (let i = count - take; i < count; i++) {
    sum += copy[i];
  }
  return sum / take;
}

/**
 * Exposure-invariant, noise-resistant optical focus evaluation for an image region
 * (localized eye patch, subject tile, or landscape tile).
 */
export function computeRegionFocusMetrics(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  box: PixelBox,
  maxEvalSide = 160
): RegionFocusMetrics {
  const patch = extractGrayPatch(rgba, imgW, imgH, box, maxEvalSide);
  if (!patch || patch.w < 6 || patch.h < 6) {
    return {
      focusScore: 0,
      edgeSteepness: 0,
      structureRatio: 0,
      contrastRange: 0,
      hasTexture: false,
    };
  }

  const { gray, w, h } = patch;
  const total = w * h;

  // 1. Robust local dynamic range via 256-bin histogram (p95 - p05)
  const hist = new Uint32Array(256);
  for (let i = 0; i < total; i++) {
    const bin = Math.max(0, Math.min(255, Math.round(gray[i])));
    hist[bin]++;
  }
  const p05Target = Math.floor(total * 0.05);
  const p95Target = Math.floor(total * 0.95);
  let acc = 0;
  let p05 = 0;
  let p95 = 255;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= p05Target) {
      p05 = b;
      break;
    }
  }
  acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= p95Target) {
      p95 = b;
      break;
    }
  }
  const contrastRange = Math.max(0, p95 - p05);
  const normDiv = Math.max(32, contrastRange);

  // 2. 3x3 Gaussian-smoothed copy to measure optical blur attenuation (Reblur / Crete sharpness principle)
  const smooth = new Float32Array(total);
  for (let r = 0; r < h; r++) {
    const r0 = Math.max(0, r - 1) * w;
    const r1 = r * w;
    const r2 = Math.min(h - 1, r + 1) * w;
    for (let c = 0; c < w; c++) {
      const c0 = Math.max(0, c - 1);
      const c2 = Math.min(w - 1, c + 1);
      smooth[r1 + c] =
        (gray[r0 + c0] +
          2 * gray[r0 + c] +
          gray[r0 + c2] +
          2 * gray[r1 + c0] +
          4 * gray[r1 + c] +
          2 * gray[r1 + c2] +
          gray[r2 + c0] +
          2 * gray[r2 + c] +
          gray[r2 + c2]) /
        16;
    }
  }

  // 3. Per-pixel 1px Sobel, smoothed Sobel, 1px Laplacian, and 2px-stride Laplacian
  const innerCount = Math.max(1, (h - 2) * (w - 2));
  const g1Arr = new Float32Array(innerCount);
  const g1RawArr = new Float32Array(innerCount);
  const gSmArr = new Float32Array(innerCount);
  const lap1Arr = new Float32Array(innerCount);
  const lap2Arr = new Float32Array(innerCount);

  let idx = 0;
  let lap2Idx = 0;
  let sumG1 = 0;

  for (let r = 1; r < h - 1; r++) {
    const rm1 = (r - 1) * w;
    const r0 = r * w;
    const rp1 = (r + 1) * w;
    for (let c = 1; c < w - 1; c++) {
      const gx =
        -gray[rm1 + c - 1] +
        gray[rm1 + c + 1] -
        2 * gray[r0 + c - 1] +
        2 * gray[r0 + c + 1] -
        gray[rp1 + c - 1] +
        gray[rp1 + c + 1];
      const gy =
        -gray[rm1 + c - 1] -
        2 * gray[rm1 + c] -
        gray[rm1 + c + 1] +
        gray[rp1 + c - 1] +
        2 * gray[rp1 + c] +
        gray[rp1 + c + 1];
      const gRaw = Math.hypot(gx, gy) / 4; // scale to ~[0..255]
      const gNorm = gRaw / normDiv;

      const sgx =
        -smooth[rm1 + c - 1] +
        smooth[rm1 + c + 1] -
        2 * smooth[r0 + c - 1] +
        2 * smooth[r0 + c + 1] -
        smooth[rp1 + c - 1] +
        smooth[rp1 + c + 1];
      const sgy =
        -smooth[rm1 + c - 1] -
        2 * smooth[rm1 + c] -
        smooth[rm1 + c + 1] +
        smooth[rp1 + c - 1] +
        2 * smooth[rp1 + c] +
        smooth[rp1 + c + 1];
      const gSmNorm = Math.hypot(sgx, sgy) / (4 * normDiv);

      const lap1 =
        Math.abs(4 * gray[r0 + c] - gray[rm1 + c] - gray[rp1 + c] - gray[r0 + c - 1] - gray[r0 + c + 1]) /
        normDiv;

      g1Arr[idx] = gNorm;
      g1RawArr[idx] = gRaw;
      gSmArr[idx] = gSmNorm;
      lap1Arr[idx] = lap1;
      sumG1 += gNorm;
      idx++;

      if (r >= 2 && r < h - 2 && c >= 2 && c < w - 2) {
        const lap2 =
          Math.abs(
            4 * gray[r0 + c] -
              gray[(r - 2) * w + c] -
              gray[(r + 2) * w + c] -
              gray[r0 + c - 2] -
              gray[r0 + c + 2]
          ) / normDiv;
        lap2Arr[lap2Idx++] = lap2;
      }
    }
  }

  const topG1 = topFractionMean(g1Arr, idx, 0.12);
  const topG1Raw = topFractionMean(g1RawArr, idx, 0.12);
  const topGSmooth = topFractionMean(gSmArr, idx, 0.12);
  const topLap1 = topFractionMean(lap1Arr, idx, 0.12);
  const topLap2 = lap2Idx > 0 ? topFractionMean(lap2Arr, lap2Idx, 0.12) : topLap1 * 1.4;

  const meanG1 = sumG1 / Math.max(1, idx);
  const structureRatio = topG1 / (meanG1 + 1e-4);

  // Reblur attenuation: tack-sharp edges lose 25–55% gradient after 3x3 Gaussian; defocused edges lose < 12%
  const reblurDrop = Math.max(0, (topG1 - topGSmooth) / (topG1 + 1e-4));
  const reblurScore = Math.min(1, reblurDrop / 0.34);

  // Fine-to-coarse Laplacian ratio: sharp 1px edges have lap1/lap2 ~ 0.65–1.0; blurred edges drop < 0.35
  const lapRatio = topLap1 / (topLap2 + 1e-4);
  const lapRatioScore = Math.min(1, Math.max(0, (lapRatio - 0.22) / 0.52));

  const edgeSteepness = Math.min(1, Math.max(0, 0.55 * reblurScore + 0.45 * lapRatioScore));

  // Acutance magnitude components (contrast-normalized so dark eyes in shade still score accurately)
  const edgeMagScore = Math.min(1, topG1 / 0.58);
  const lapMagScore = Math.min(1, topLap1 / 0.55);

  // Flat-noise & low-texture suppression:
  // Real focused eyes/feathers have concentrated structure (structureRatio >= 2.0) and real tonal contrast.
  // Flat uniform ISO grain has structureRatio ~ 1.4–1.7 with low contrastRange.
  const contrastGate = Math.min(1, Math.max(0, (contrastRange - 12) / 36));
  const structureGate = Math.min(1, Math.max(0.25, (structureRatio - 1.45) / 1.15));

  const rawCombined =
    (0.40 * edgeSteepness + 0.32 * lapMagScore + 0.28 * edgeMagScore) *
    contrastGate *
    structureGate;

  const focusScore = Math.round(Math.max(0, Math.min(100, rawCombined * 108)));
  const hasTexture = contrastRange >= 18 && topG1Raw >= 5.5;

  return {
    focusScore,
    edgeSteepness: Number(edgeSteepness.toFixed(3)),
    structureRatio: Number(structureRatio.toFixed(2)),
    contrastRange,
    hasTexture,
  };
}

/**
 * Evaluate how much of a subject (or landscape) box is sharply in focus across an N x N tile grid,
 * automatically ignoring flat bokeh/sky border tiles.
 */
export function computeSubjectGridFocus(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  box: PixelBox,
  gridN = 4
): SubjectGridMetrics {
  const clamped = clampBox(box, imgW, imgH);
  if (!clamped) {
    return { subjectFocusScore: 0, inFocusFraction: 0, sharpFraction: 0, structuredTiles: 0 };
  }

  // If the subject box is very small, evaluate it directly as one tile
  if (clamped.width < 48 || clamped.height < 48) {
    const single = computeRegionFocusMetrics(rgba, imgW, imgH, clamped, 160);
    return {
      subjectFocusScore: single.focusScore,
      inFocusFraction: single.focusScore >= 44 ? 1 : 0,
      sharpFraction: single.focusScore >= 58 ? 1 : 0,
      structuredTiles: single.hasTexture ? 1 : 0,
    };
  }

  const tileScores: number[] = [];
  const tw = clamped.width / gridN;
  const th = clamped.height / gridN;

  for (let r = 0; r < gridN; r++) {
    for (let c = 0; c < gridN; c++) {
      const m = computeRegionFocusMetrics(
        rgba,
        imgW,
        imgH,
        {
          x: clamped.x + c * tw,
          y: clamped.y + r * th,
          width: tw,
          height: th,
        },
        128
      );
      if (m.hasTexture) {
        tileScores.push(m.focusScore);
      }
    }
  }

  if (tileScores.length === 0) {
    const whole = computeRegionFocusMetrics(rgba, imgW, imgH, clamped, 160);
    return {
      subjectFocusScore: whole.focusScore,
      inFocusFraction: whole.focusScore >= 44 ? 1 : 0,
      sharpFraction: whole.focusScore >= 58 ? 1 : 0,
      structuredTiles: 0,
    };
  }

  tileScores.sort((a, b) => b - a);
  const topCount = Math.max(1, Math.ceil(tileScores.length * 0.6));
  let topSum = 0;
  for (let i = 0; i < topCount; i++) {
    topSum += tileScores[i];
  }
  const subjectFocusScore = Math.round(topSum / topCount);
  const inFocusFraction = tileScores.filter((s) => s >= 44).length / tileScores.length;
  const sharpFraction = tileScores.filter((s) => s >= 58).length / tileScores.length;

  return {
    subjectFocusScore,
    inFocusFraction,
    sharpFraction,
    structuredTiles: tileScores.length,
  };
}

// ============================================================================
// SUBJECT & EYE-FOCUS QUALITY DECISION RULES
// ============================================================================

const EYE_HIGH_FOCUS_MIN = 58;
const EYE_HIGH_STEEPNESS_MIN = 0.40;
const EYE_BLURRY_MAX = 38;
const EYE_BLURRY_STEEPNESS_MAX = 0.24;

const SUBJECT_MOSTLY_IN_FOCUS_MIN = 45;
const SUBJECT_IN_FOCUS_FRACTION_MIN = 0.42;

function subjectNoun(cat?: SubjectCategory | null): string {
  switch (cat) {
    case "birds":
      return "Bird";
    case "animals":
      return "Animal";
    case "people":
      return "Person";
    default:
      return "Subject";
  }
}

/**
 * Core Image Quality Classification Policy:
 * - For birds / animals / people:
 *   - Eye clearly in focus -> "hi" (High)
 *   - Eye not in focus or blurry -> "low" (Low)
 *   - Subject mostly in focus (eye mildly soft or not visible) -> "mid" (Medium)
 * - For landscape:
 *   - Structured scene sharply in focus -> "hi"
 *   - Mostly in focus -> "mid"
 *   - Soft / blurred -> "low"
 */
export function classifyImageQuality(opts: {
  subjectCategory: SubjectCategory | null;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  subjectBox: PixelBox | null;
  eyeBoxes: PixelBox[];
}): QualityEvaluationResult {
  const { subjectCategory, rgba, width, height, subjectBox, eyeBoxes } = opts;

  // Landscape branch: no animal/person eyes — evaluate structured scenic sharpness across frame
  if (subjectCategory === "landscape") {
    const fullBox: PixelBox = { x: 0, y: 0, width, height };
    const grid = computeSubjectGridFocus(rgba, width, height, fullBox, 5);
    if (grid.subjectFocusScore >= 58 && grid.sharpFraction >= 0.45) {
      return {
        tier: "hi",
        qualityScore: grid.subjectFocusScore,
        eyeFocusScore: null,
        subjectFocusScore: grid.subjectFocusScore,
        reason: "Landscape details are sharply in focus",
        eyeDetected: false,
        subjectDetected: true,
      };
    }
    if (grid.subjectFocusScore >= 40 && grid.inFocusFraction >= 0.35) {
      return {
        tier: "mid",
        qualityScore: grid.subjectFocusScore,
        eyeFocusScore: null,
        subjectFocusScore: grid.subjectFocusScore,
        reason: "Landscape is mostly in focus",
        eyeDetected: false,
        subjectDetected: true,
      };
    }
    return {
      tier: "low",
      qualityScore: grid.subjectFocusScore,
      eyeFocusScore: null,
      subjectFocusScore: grid.subjectFocusScore,
      reason: "Landscape appears soft or blurry",
      eyeDetected: false,
      subjectDetected: true,
    };
  }

  const noun = subjectNoun(subjectCategory);

  // Measure subject sharpness (either inside ML-localized subject box or central 60% fallback)
  const evalSubjectBox: PixelBox = subjectBox ?? {
    x: Math.round(width * 0.2),
    y: Math.round(height * 0.2),
    width: Math.round(width * 0.6),
    height: Math.round(height * 0.6),
  };
  const subjectGrid = computeSubjectGridFocus(rgba, width, height, evalSubjectBox, 4);

  // Evaluate all ML-localized eye regions (picking the sharpest near-eye for 3/4 wildlife & portraits)
  const validEyes = eyeBoxes
    .map((eb) => computeRegionFocusMetrics(rgba, width, height, eb, 128))
    .filter((m) => m.contrastRange > 0 || m.focusScore > 0);

  if (validEyes.length > 0) {
    validEyes.sort((a, b) => b.focusScore - a.focusScore);
    const bestEye = validEyes[0];
    const combinedScore = Math.round(0.70 * bestEye.focusScore + 0.30 * subjectGrid.subjectFocusScore);

    // Rule 1: Subject eye is clearly in focus -> HIGH
    if (
      bestEye.focusScore >= EYE_HIGH_FOCUS_MIN &&
      bestEye.edgeSteepness >= EYE_HIGH_STEEPNESS_MIN &&
      subjectGrid.subjectFocusScore >= 30
    ) {
      return {
        tier: "hi",
        qualityScore: Math.max(bestEye.focusScore, combinedScore),
        eyeFocusScore: bestEye.focusScore,
        subjectFocusScore: subjectGrid.subjectFocusScore,
        reason: `${noun} eye is clearly in focus`,
        eyeDetected: true,
        subjectDetected: Boolean(subjectBox),
      };
    }

    // Rule 3: Eye is NOT in focus or is blurry -> LOW
    if (
      bestEye.focusScore < EYE_BLURRY_MAX ||
      bestEye.edgeSteepness < EYE_BLURRY_STEEPNESS_MAX
    ) {
      return {
        tier: "low",
        qualityScore: Math.min(bestEye.focusScore, combinedScore),
        eyeFocusScore: bestEye.focusScore,
        subjectFocusScore: subjectGrid.subjectFocusScore,
        reason: `${noun} eye is out of focus or blurry`,
        eyeDetected: true,
        subjectDetected: Boolean(subjectBox),
      };
    }

    // Rule 2: Eye is borderline/slightly soft, check whether the subject itself is mostly in focus -> MEDIUM else LOW
    if (
      subjectGrid.subjectFocusScore >= SUBJECT_MOSTLY_IN_FOCUS_MIN &&
      subjectGrid.inFocusFraction >= SUBJECT_IN_FOCUS_FRACTION_MIN
    ) {
      return {
        tier: "mid",
        qualityScore: combinedScore,
        eyeFocusScore: bestEye.focusScore,
        subjectFocusScore: subjectGrid.subjectFocusScore,
        reason: `${noun} is mostly in focus`,
        eyeDetected: true,
        subjectDetected: Boolean(subjectBox),
      };
    }

    return {
      tier: "low",
      qualityScore: combinedScore,
      eyeFocusScore: bestEye.focusScore,
      subjectFocusScore: subjectGrid.subjectFocusScore,
      reason: `${noun} eye and body are soft or blurry`,
      eyeDetected: true,
      subjectDetected: Boolean(subjectBox),
    };
  }

  // No eye localized (e.g., subject facing away or very distant):
  // High requires confirmed eye in focus; mostly-in-focus subject gets Medium; blurry gets Low.
  if (
    subjectGrid.subjectFocusScore >= SUBJECT_MOSTLY_IN_FOCUS_MIN &&
    subjectGrid.inFocusFraction >= SUBJECT_IN_FOCUS_FRACTION_MIN
  ) {
    return {
      tier: "mid",
      qualityScore: subjectGrid.subjectFocusScore,
      eyeFocusScore: null,
      subjectFocusScore: subjectGrid.subjectFocusScore,
      reason: `${noun} is mostly in focus`,
      eyeDetected: false,
      subjectDetected: Boolean(subjectBox),
    };
  }

  return {
    tier: "low",
    qualityScore: subjectGrid.subjectFocusScore,
    eyeFocusScore: null,
    subjectFocusScore: subjectGrid.subjectFocusScore,
    reason: `${noun} is out of focus or blurry`,
    eyeDetected: false,
    subjectDetected: Boolean(subjectBox),
  };
}
