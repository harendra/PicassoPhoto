import type { Asset, SubjectCategory } from "../types";

/** Continuous shooting window: consecutive images within 60 seconds share one sampled ML inference. */
export const SUBJECT_BURST_WINDOW_MS = 60_000;

export interface SubjectBurstJob {
  burstKey: string;
  /** Single representative image sampled from this 60-second continuous burst */
  sampleAsset: Asset;
  /** All asset IDs in this burst that should receive the sample's classification */
  targetAssetIds: string[];
  /** Total images belonging to this 60-second burst (including already-classified ones) */
  burstSize: number;
  /** Latest timestamp in this burst (for newest-first processing priority) */
  latestTimestampMs: number;
  /** If an existing classified neighbor already exists in this 60s burst (incremental mode), reuse it immediately */
  inherited?: {
    category: SubjectCategory;
    confidence: number;
  };
}

export interface SubjectBurstPlan {
  jobs: SubjectBurstJob[];
  /** Total active image assets in library (excluding trashed & videos) */
  totalActiveImages: number;
  /** Already classified active images prior to this plan */
  alreadyClassifiedImages: number;
  /** Total target images that will be classified by executing `jobs` */
  pendingImages: number;
  /** How many images require actual ML inference (jobs without `inherited`) */
  mlSampleCount: number;
  /** How many extra images are classified for free via 60-second burst sampling */
  burstSavingsCount: number;
}

export const SUBJECT_CATEGORIES: Array<{
  id: SubjectCategory;
  label: string;
  description: string;
}> = [
  { id: "birds", label: "Birds", description: "Wild birds, raptors, owls, waterfowl & songbirds" },
  { id: "animals", label: "Animals", description: "Wildlife, mammals, pets, marine life & creatures" },
  { id: "people", label: "People", description: "Portraits, family, friends & candid human moments" },
  { id: "landscape", label: "Landscape", description: "Mountains, coastlines, forests, sky & scenery" },
];

export function subjectCategoryLabel(cat?: SubjectCategory | string | null): string {
  switch (cat) {
    case "birds":
      return "Birds";
    case "animals":
      return "Animals";
    case "people":
      return "People";
    case "landscape":
      return "Landscape";
    default:
      return "Unclassified";
  }
}

/**
 * Logical parent directory treats sibling `RAW/` and `JPEG/` subfolders under the same shoot folder
 * as one burst scope so simultaneous RAW+JPEG pairs always collapse into a single 60-second burst.
 */
function logicalParentScope(filePath: string): string {
  const norm = filePath.replace(/\\/g, "/");
  const lastSlash = norm.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  const parent = norm.slice(0, lastSlash);
  const prevSlash = parent.lastIndexOf("/");
  const leaf = (prevSlash >= 0 ? parent.slice(prevSlash + 1) : parent).toLowerCase();
  if ((leaf === "raw" || leaf === "jpeg" || leaf === "jpg") && prevSlash > 0) {
    return parent.slice(0, prevSlash).toLowerCase();
  }
  return parent.toLowerCase();
}

function parseAssetTimestampMs(asset: Asset): number | null {
  const candidates = [asset.capturedAt, asset.effectiveDate, asset.fileModifiedAt, asset.fileCreatedAt];
  for (const raw of candidates) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Pick the best single representative image from a 60-second continuous burst:
 * prefers a `hi` quality frame nearest the middle of the sequence, otherwise the middle frame
 * (statistically sharpest & best centered in continuous shooting).
 */
function pickRepresentativeSample(members: Asset[]): Asset {
  if (members.length === 1) return members[0];
  const midIdx = Math.floor(members.length / 2);

  let bestHi: Asset | null = null;
  let bestHiDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < members.length; i++) {
    if (members[i].qualityTier === "hi") {
      const dist = Math.abs(i - midIdx);
      if (dist < bestHiDist) {
        bestHiDist = dist;
        bestHi = members[i];
      }
    }
  }
  return bestHi || members[midIdx];
}

/**
 * Group active library images into continuous 60-second bursts and build an optimal sampling plan
 * where ONLY ONE representative image per burst is passed to the ML model.
 */
export function buildSubjectBurstPlan(
  assets: Asset[],
  options?: {
    forceReanalyze?: boolean;
    preserveUserOverrides?: boolean;
    windowMs?: number;
  }
): SubjectBurstPlan {
  const forceReanalyze = options?.forceReanalyze ?? false;
  const preserveUserOverrides = options?.preserveUserOverrides ?? true;
  const windowMs = options?.windowMs ?? SUBJECT_BURST_WINDOW_MS;

  const activeImages = assets.filter((a) => !a.isTrashed && a.mediaType !== "video");
  const alreadyClassifiedImages = activeImages.filter((a) => Boolean(a.subjectCategory)).length;

  // Bucket by logical shoot folder + camera model so unrelated folders/cameras never merge
  const scopedBuckets = new Map<string, Array<{ asset: Asset; ts: number }>>();
  const undated: Asset[] = [];

  for (const asset of activeImages) {
    const ts = parseAssetTimestampMs(asset);
    if (ts == null) {
      undated.push(asset);
      continue;
    }
    const scope = `${asset.folderId}::${logicalParentScope(asset.filePath)}::${(
      asset.exif?.cameraModel || ""
    )
      .trim()
      .toLowerCase()}`;
    let bucket = scopedBuckets.get(scope);
    if (!bucket) {
      bucket = [];
      scopedBuckets.set(scope, bucket);
    }
    bucket.push({ asset, ts });
  }

  const allClusters: Array<{ members: Asset[]; latestTs: number }> = [];

  for (const bucket of scopedBuckets.values()) {
    bucket.sort((a, b) => {
      if (a.ts !== b.ts) return a.ts - b.ts;
      return a.asset.fileName < b.asset.fileName ? -1 : a.asset.fileName > b.asset.fileName ? 1 : 0;
    });

    let current: Asset[] = [];
    let prevTs = 0;

    for (const item of bucket) {
      if (current.length === 0) {
        current = [item.asset];
        prevTs = item.ts;
      } else if (item.ts - prevTs <= windowMs) {
        // Continuous burst: taken within 60 seconds of the previous shot
        current.push(item.asset);
        prevTs = item.ts;
      } else {
        allClusters.push({ members: current, latestTs: prevTs });
        current = [item.asset];
        prevTs = item.ts;
      }
    }
    if (current.length > 0) {
      allClusters.push({ members: current, latestTs: prevTs });
    }
  }

  // Undated photos remain individual 1-photo clusters
  for (const a of undated) {
    allClusters.push({ members: [a], latestTs: 0 });
  }

  // Process newest shoots first so the top of the library populates immediately
  allClusters.sort((a, b) => b.latestTs - a.latestTs);

  const jobs: SubjectBurstJob[] = [];
  let pendingImages = 0;
  let mlSampleCount = 0;

  for (const cluster of allClusters) {
    const targets = cluster.members.filter((a) => {
      if (preserveUserOverrides && a.subjectSource === "user" && a.subjectCategory) {
        return false;
      }
      if (forceReanalyze) return true;
      return !a.subjectCategory;
    });

    if (targets.length === 0) continue;

    // In incremental mode, if another photo in the exact same 60s burst was already classified, inherit immediately
    let inherited: { category: SubjectCategory; confidence: number } | undefined;
    if (!forceReanalyze) {
      const existing = cluster.members.find((a) => Boolean(a.subjectCategory));
      if (existing?.subjectCategory) {
        inherited = {
          category: existing.subjectCategory,
          confidence: existing.subjectConfidence ?? 0.85,
        };
      }
    }

    const sampleAsset = pickRepresentativeSample(forceReanalyze ? cluster.members : targets);
    jobs.push({
      burstKey: `${sampleAsset.id}:${cluster.members.length}`,
      sampleAsset,
      targetAssetIds: targets.map((a) => a.id),
      burstSize: cluster.members.length,
      latestTimestampMs: cluster.latestTs,
      inherited,
    });
    pendingImages += targets.length;
    if (!inherited) {
      mlSampleCount++;
    }
  }

  return {
    jobs,
    totalActiveImages: activeImages.length,
    alreadyClassifiedImages,
    pendingImages,
    mlSampleCount,
    burstSavingsCount: Math.max(0, pendingImages - mlSampleCount),
  };
}
