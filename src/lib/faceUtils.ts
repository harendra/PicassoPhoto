import type { Asset, DetectedFaceInput, FaceBbox, PersonCluster } from "../types";

export const FACE_MATCH_DISTANCE_THRESHOLD = 0.54;

/**
 * Compute optical focus / sharpness score for a detected face using Variance of Laplacian
 * over the inner facial region (eyes, nose, mouth), weighted by face resolution and detector confidence.
 * Higher score = sharper, cleaner, more in-focus portrait face sample.
 */
export function computeFaceSharpnessScore(
  rgba: Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  box: { x: number; y: number; width: number; height: number },
  confidence: number
): number {
  const bx = Math.max(0, Math.floor(box.x));
  const by = Math.max(0, Math.floor(box.y));
  const bw = Math.min(imgWidth - bx, Math.ceil(box.width));
  const bh = Math.min(imgHeight - by, Math.ceil(box.height));
  if (bw < 12 || bh < 12) return 0;

  // Focus on inner facial features (eyes/nose/mouth) rather than background corners
  const x0 = Math.max(1, bx + Math.floor(bw * 0.15));
  const x1 = Math.min(imgWidth - 2, bx + Math.ceil(bw * 0.85));
  const y0 = Math.max(1, by + Math.floor(bh * 0.12));
  const y1 = Math.min(imgHeight - 2, by + Math.ceil(bh * 0.82));
  if (x1 <= x0 + 2 || y1 <= y0 + 2) return 0;

  // Sample step keeps computation <0.5ms even on large high-res face boxes
  const step = Math.max(1, Math.floor(Math.min(x1 - x0, y1 - y0) / 64));

  const lum = (px: number, py: number): number => {
    const idx = (py * imgWidth + px) * 4;
    return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  };

  let count = 0;
  let sum = 0;
  let sumSq = 0;

  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const center = lum(x, y);
      const lap =
        lum(x - 1, y) + lum(x + 1, y) + lum(x, y - 1) + lum(x, y + 1) - 4 * center;
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count < 9) return 0;
  const mean = sum / count;
  const laplacianVariance = Math.max(0, sumSq / count - mean * mean);

  // Reward well-resolved faces (up to 120px) and strong detector confidence
  const minSide = Math.min(bw, bh);
  const sizeFactor = Math.min(1.25, Math.max(0.25, minSide / 96));
  const confFactor = Math.max(0.3, Math.min(1.0, confidence));

  return Number((laplacianVariance * sizeFactor * confFactor).toFixed(2));
}

/**
 * Expand a tight face bounding box into a balanced square portrait avatar crop with natural
 * headroom for hair and chin, clamped safely inside image dimensions.
 */
export function computePortraitCropRect(
  imgWidth: number,
  imgHeight: number,
  box: { x: number; y: number; width: number; height: number }
): FaceBbox {
  const cx = box.x + box.width * 0.5;
  // Shift slightly upward so hair/forehead has natural framing like Google/Apple Photos avatars
  const cy = box.y + box.height * 0.44;
  const baseSide = Math.max(box.width * 1.56, box.height * 1.64);
  const maxAllowed = Math.min(imgWidth, imgHeight);
  const side = Math.max(24, Math.min(maxAllowed, baseSide));

  let x = cx - side * 0.5;
  let y = cy - side * 0.5;
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x + side > imgWidth) x = Math.max(0, imgWidth - side);
  if (y + side > imgHeight) y = Math.max(0, imgHeight - side);

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(Math.min(side, imgWidth - x)),
    height: Math.round(Math.min(side, imgHeight - y)),
  };
}

export function euclideanDistance(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    sumSq += d * d;
  }
  return Math.sqrt(sumSq);
}

/**
 * Browser-preview / in-memory clustering mirror of Rust's `Database::save_asset_faces`:
 * clusters faces by 128-d Euclidean distance (<= 0.54) and always promotes the sharpest face avatar.
 */
export interface LocalPersonClusterState extends PersonCluster {
  centroid?: number[];
  sampleCount?: number;
}

export function mergeDetectedFacesIntoLocalPeople(
  prevPeople: LocalPersonClusterState[],
  assetId: string,
  faces: DetectedFaceInput[]
): LocalPersonClusterState[] {
  // Remove prior associations for this asset (supports clean re-scan)
  const next: LocalPersonClusterState[] = prevPeople.map((p) => ({
    ...p,
    assetIds: p.assetIds.filter((id) => id !== assetId),
    centroid: p.centroid ? [...p.centroid] : undefined,
  }));

  let maxNum = next.length;
  for (const p of next) {
    const m = /^Person\s+(\d+)$/i.exec(p.name.trim());
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }

  const usedInPhoto = new Set<string>();

  for (const face of faces) {
    let bestIdx = -1;
    let bestDist = FACE_MATCH_DISTANCE_THRESHOLD;

    if (face.descriptor.length > 0) {
      for (let i = 0; i < next.length; i++) {
        const cl = next[i];
        if (usedInPhoto.has(cl.id) || !cl.centroid || cl.centroid.length !== face.descriptor.length) {
          continue;
        }
        const dist = euclideanDistance(cl.centroid, face.descriptor);
        if (dist <= bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }

    if (bestIdx >= 0) {
      const cl = next[bestIdx];
      usedInPhoto.add(cl.id);
      if (!cl.assetIds.includes(assetId)) {
        cl.assetIds.push(assetId);
      }
      cl.assetCount = cl.assetIds.length;
      if (cl.centroid && cl.centroid.length === face.descriptor.length) {
        const prevN = Math.max(1, cl.sampleCount ?? cl.assetIds.length - 1);
        const nextN = prevN + 1;
        for (let k = 0; k < cl.centroid.length; k++) {
          cl.centroid[k] = (cl.centroid[k] * prevN + face.descriptor[k]) / nextN;
        }
        cl.sampleCount = nextN;
      }
      if (face.faceCropDataUrl && face.sharpness > (cl.bestSharpness ?? 0)) {
        cl.bestSharpness = face.sharpness;
        cl.avatarDataUrl = face.faceCropDataUrl;
        cl.coverAssetId = assetId;
      }
    } else {
      maxNum++;
      const newId = `p-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      usedInPhoto.add(newId);
      next.push({
        id: newId,
        name: `Person ${maxNum}`,
        isNamed: false,
        assetIds: [assetId],
        assetCount: 1,
        coverAssetId: assetId,
        avatarDataUrl: face.faceCropDataUrl || null,
        bestSharpness: face.sharpness,
        centroid: [...face.descriptor],
        sampleCount: 1,
        isHidden: false,
      });
    }
  }

  return next
    .filter((p) => p.assetIds.length > 0 || p.isNamed)
    .map((p) => ({ ...p, assetCount: p.assetIds.length }))
    .sort((a, b) => {
      const namedDiff = Number(Boolean(b.isNamed)) - Number(Boolean(a.isNamed));
      if (namedDiff !== 0) return namedDiff;
      const cntDiff = b.assetIds.length - a.assetIds.length;
      if (cntDiff !== 0) return cntDiff;
      return a.name.localeCompare(b.name);
    });
}

/**
 * Rebuild every Asset's `peopleNames` array from the canonical `PersonCluster[]` list
 * so naming or merging a person instantly updates searchability across the entire app.
 */
export function applyPeopleNamesToAssets(assets: Asset[], people: PersonCluster[]): Asset[] {
  const namesByAsset = new Map<string, string[]>();
  for (const person of people) {
    if (person.isHidden) continue;
    const clean = person.name.trim();
    if (!clean) continue;
    for (const aid of person.assetIds) {
      let arr = namesByAsset.get(aid);
      if (!arr) {
        arr = [];
        namesByAsset.set(aid, arr);
      }
      if (!arr.some((n) => n.toLowerCase() === clean.toLowerCase())) {
        arr.push(clean);
      }
    }
  }

  let changedAny = false;
  const updated = assets.map((a) => {
    const nextNames = namesByAsset.get(a.id) || [];
    const same =
      a.peopleNames.length === nextNames.length &&
      a.peopleNames.every((v, idx) => v === nextNames[idx]);
    if (same) return a;
    changedAny = true;
    return { ...a, peopleNames: nextNames };
  });

  return changedAny ? updated : assets;
}
