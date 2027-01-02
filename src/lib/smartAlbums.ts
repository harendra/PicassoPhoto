import type {
  Album,
  Asset,
  ColorLabel,
  DominantColorSwatch,
  SmartAlbumRules,
} from "../types";

export const COLOR_LABELS: Array<{
  id: ColorLabel;
  key: string;
  label: string;
  dotClass: string;
  ringClass: string;
}> = [
  { id: "red", key: "6", label: "Red", dotClass: "bg-rose-500", ringClass: "ring-rose-400" },
  { id: "yellow", key: "7", label: "Yellow", dotClass: "bg-amber-400", ringClass: "ring-amber-300" },
  { id: "green", key: "8", label: "Green", dotClass: "bg-emerald-500", ringClass: "ring-emerald-400" },
  { id: "blue", key: "9", label: "Blue", dotClass: "bg-sky-500", ringClass: "ring-sky-400" },
];

export const DOMINANT_COLOR_SWATCHES: Array<{
  id: DominantColorSwatch;
  label: string;
  hex: string;
}> = [
  { id: "red", label: "Red", hex: "#e11d48" },
  { id: "orange", label: "Orange", hex: "#f97316" },
  { id: "yellow", label: "Yellow", hex: "#eab308" },
  { id: "green", label: "Green", hex: "#22c55e" },
  { id: "teal", label: "Teal", hex: "#14b8a6" },
  { id: "blue", label: "Blue", hex: "#3b82f6" },
  { id: "purple", label: "Purple", hex: "#a855f7" },
  { id: "pink", label: "Pink", hex: "#ec4899" },
  { id: "brown", label: "Brown", hex: "#92400e" },
  { id: "monochrome", label: "Monochrome", hex: "#9ca3af" },
];

export function normalizeTagPath(raw: string): string {
  return raw
    .split(">")
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" > ");
}

/**
 * Hierarchical tag matching with parent inheritance:
 * Searching/filtering by `"Wildlife"` matches `"Wildlife > Birds > Kingfisher"`.
 * Searching `"Wildlife > Birds"` matches `"Wildlife > Birds > Kingfisher"`.
 */
export function matchesTagHierarchy(assetTags: string[] | undefined, queryTag: string): boolean {
  if (!assetTags || assetTags.length === 0) return false;
  const needle = normalizeTagPath(queryTag).toLowerCase();
  if (!needle) return true;
  for (const raw of assetTags) {
    const norm = normalizeTagPath(raw).toLowerCase();
    if (norm === needle || norm.startsWith(`${needle} > `)) {
      return true;
    }
    // Also allow matching any individual node name in the hierarchy (e.g. "Kingfisher")
    const segments = norm.split(" > ");
    if (segments.some((seg) => seg === needle || seg.includes(needle))) {
      return true;
    }
  }
  return false;
}

/**
 * Unified search matcher supporting:
 * - Multi-person / multi-term AND queries: `person:"Alice" AND person:"Bob"`, `Alice + Bob`
 * - Prefixed tokens: `person:Alice`, `tag:Wildlife`, `color:blue`, `camera:Nikon`, `rating:5`, `flag:pick`
 * - Free-text matching across filename, title, caption, creator, copyright, OCR text, people,
 *   hierarchical tags, subjects, species, location, camera, and lens.
 */
export function matchesUnifiedSearchQuery(asset: Asset, rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;

  // Split by explicit AND or `+` (outside quotes) into required clauses
  const clauses = splitSearchClauses(trimmed);
  if (clauses.length === 0) return true;

  return clauses.every((clause) => matchesSingleSearchClause(asset, clause));
}

function splitSearchClauses(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
      continue;
    }
    if (!inQuotes && ch === "+") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    if (
      !inQuotes &&
      raw.slice(i, i + 5).toUpperCase() === " AND " &&
      cur.trim().length > 0
    ) {
      parts.push(cur.trim());
      cur = "";
      i += 4;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function stripQuotes(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function matchesSingleSearchClause(a: Asset, rawClause: string): boolean {
  const clause = rawClause.trim();
  if (!clause) return true;

  const colonIdx = clause.indexOf(":");
  if (colonIdx > 0 && colonIdx < 12) {
    const prefix = clause.slice(0, colonIdx).toLowerCase();
    const val = stripQuotes(clause.slice(colonIdx + 1)).toLowerCase();
    if (!val) return true;
    switch (prefix) {
      case "person":
      case "people":
        return a.peopleNames.some((p) => p.toLowerCase().includes(val));
      case "tag":
        return matchesTagHierarchy(a.tags, val) || a.aiKeywords.some((k) => k.toLowerCase().includes(val));
      case "color":
        return (a.dominantColor || "").toLowerCase() === val || (a.colorLabel || "").toLowerCase() === val;
      case "label":
        return (a.colorLabel || "").toLowerCase() === val;
      case "flag":
        return a.flag.toLowerCase() === val;
      case "rating": {
        const n = parseInt(val.replace(/^\D+/, ""), 10);
        return Number.isFinite(n) ? a.rating >= n : true;
      }
      case "camera":
        return (a.exif?.cameraModel || "").toLowerCase().includes(val);
      case "lens":
        return (a.exif?.lensModel || "").toLowerCase().includes(val);
      case "subject":
        return (a.subjectCategory || "").toLowerCase() === val;
      case "species":
        return (
          (a.speciesName || "").toLowerCase().includes(val) ||
          (a.speciesFamily || "").toLowerCase().includes(val)
        );
      case "year":
        return a.effectiveDate.startsWith(val);
      default:
        break;
    }
  }

  const q = stripQuotes(clause).toLowerCase();
  if (!q) return true;
  return (
    a.fileName.toLowerCase().includes(q) ||
    (a.title || "").toLowerCase().includes(q) ||
    (a.creator || "").toLowerCase().includes(q) ||
    (a.copyright || "").toLowerCase().includes(q) ||
    (a.ocrText || "").toLowerCase().includes(q) ||
    (a.locationPlaceName || "").toLowerCase().includes(q) ||
    (a.subjectCategory || "").toLowerCase().includes(q) ||
    (a.speciesName || "").toLowerCase().includes(q) ||
    (a.speciesFamily || "").toLowerCase().includes(q) ||
    (a.aiSubject || "").toLowerCase().includes(q) ||
    (a.aiCaption || "").toLowerCase().includes(q) ||
    (a.dominantColor || "").toLowerCase() === q ||
    a.aiKeywords.some((k) => k.toLowerCase().includes(q)) ||
    matchesTagHierarchy(a.tags, q) ||
    a.peopleNames.some((p) => p.toLowerCase().includes(q)) ||
    (a.exif?.cameraModel || "").toLowerCase().includes(q) ||
    (a.exif?.lensModel || "").toLowerCase().includes(q)
  );
}

export function matchesSmartAlbumRules(a: Asset, rules: SmartAlbumRules): boolean {
  if (rules.subject && rules.subject !== "any") {
    if (a.mediaType === "video" || a.subjectCategory !== rules.subject) return false;
  }
  if (rules.species && rules.species.trim()) {
    const sp = rules.species.trim().toLowerCase();
    const ok =
      (a.speciesName || "").toLowerCase().includes(sp) ||
      (a.speciesFamily || "").toLowerCase().includes(sp);
    if (!ok) return false;
  }
  if (rules.minRating && rules.minRating > 0) {
    if (a.rating < rules.minRating) return false;
  }
  if (rules.favoriteOnly && !a.isFavorite) return false;
  if (rules.flag && rules.flag !== "any") {
    if (a.flag !== rules.flag) return false;
  }
  if (rules.colorLabel && rules.colorLabel !== "any") {
    if (a.colorLabel !== rules.colorLabel) return false;
  }
  if (rules.qualityTier && rules.qualityTier !== "any") {
    if (a.qualityTier !== rules.qualityTier) return false;
  }
  if (rules.mediaType && rules.mediaType !== "all") {
    if (rules.mediaType === "raw" && a.mediaType !== "raw") return false;
    if (rules.mediaType === "video" && a.mediaType !== "video") return false;
    if (rules.mediaType === "processed" && a.mediaType !== "jpeg" && a.mediaType !== "image") return false;
  }
  if (rules.year && rules.year !== "all" && rules.year.trim()) {
    if (!a.effectiveDate.startsWith(rules.year.trim())) return false;
  }
  if (rules.cameraContains && rules.cameraContains.trim()) {
    const cam = rules.cameraContains.trim().toLowerCase();
    const matchCam =
      (a.exif?.cameraModel || "").toLowerCase().includes(cam) ||
      (a.exif?.lensModel || "").toLowerCase().includes(cam);
    if (!matchCam) return false;
  }
  if (rules.tagPrefix && rules.tagPrefix.trim()) {
    if (!matchesTagHierarchy(a.tags, rules.tagPrefix)) return false;
  }
  if (rules.personName && rules.personName.trim()) {
    const pn = rules.personName.trim().toLowerCase();
    if (!a.peopleNames.some((p) => p.toLowerCase().includes(pn))) return false;
  }
  if (rules.dominantColor && rules.dominantColor !== "any") {
    if ((a.dominantColor || "").toLowerCase() !== rules.dominantColor) return false;
  }
  if (rules.unbackedUpOnly && a.backupStatus === "cloud") return false;
  if (rules.excludeScreenshots && a.isScreenshot) return false;
  if (rules.query && rules.query.trim()) {
    if (!matchesUnifiedSearchQuery(a, rules.query)) return false;
  }
  return true;
}

export function matchesAlbum(asset: Asset, album: Album): boolean {
  if (!album.isSmart) {
    return album.assetIds.includes(asset.id);
  }
  if (album.smartRules) {
    return matchesSmartAlbumRules(asset, album.smartRules);
  }
  if (album.smartRule?.includes("rating >= 5")) {
    return asset.rating >= 5 || asset.isFavorite;
  }
  if (album.smartRule?.includes("low") || album.smartRule?.includes("mid")) {
    return asset.qualityTier === "low" || asset.qualityTier === "mid";
  }
  return false;
}

export function summarizeSmartRules(rules: SmartAlbumRules): string {
  const parts: string[] = [];
  if (rules.subject && rules.subject !== "any") parts.push(rules.subject);
  if (rules.species?.trim()) parts.push(rules.species.trim());
  if (rules.minRating && rules.minRating > 0) parts.push(`${rules.minRating}★+`);
  if (rules.favoriteOnly) parts.push("Favorites");
  if (rules.flag && rules.flag !== "any") parts.push(rules.flag === "pick" ? "Picked" : "Rejected");
  if (rules.colorLabel && rules.colorLabel !== "any") parts.push(rules.colorLabel);
  if (rules.qualityTier && rules.qualityTier !== "any") {
    parts.push(rules.qualityTier === "hi" ? "High quality" : rules.qualityTier === "mid" ? "Medium quality" : "Low quality");
  }
  if (rules.mediaType && rules.mediaType !== "all") parts.push(rules.mediaType.toUpperCase());
  if (rules.year && rules.year !== "all") parts.push(rules.year);
  if (rules.tagPrefix?.trim()) parts.push(`#${rules.tagPrefix.trim()}`);
  if (rules.personName?.trim()) parts.push(rules.personName.trim());
  if (rules.cameraContains?.trim()) parts.push(rules.cameraContains.trim());
  if (rules.dominantColor && rules.dominantColor !== "any") parts.push(rules.dominantColor);
  if (rules.unbackedUpOnly) parts.push("Not backed up");
  if (rules.excludeScreenshots) parts.push("No screenshots");
  return parts.join(" · ") || "All photos";
}

/** Client-side preview renderer matching Rust `render_rename_template` for instant preview & browser fallback. */
export function renderRenameTemplateClient(template: string, asset: Asset, seq: number): string {
  const clean = (raw: string) =>
    raw
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, "_")
      .replace(/^[._-]+|[._-]+$/g, "")
      .slice(0, 64);

  const d = new Date(asset.effectiveDate);
  const valid = !Number.isNaN(d.getTime());
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const yyyy = valid ? String(d.getUTCFullYear()) : "0000";
  const mm = valid ? pad2(d.getUTCMonth() + 1) : "01";
  const dd = valid ? pad2(d.getUTCDate()) : "01";
  const hh = valid ? pad2(d.getUTCHours()) : "00";
  const mi = valid ? pad2(d.getUTCMinutes()) : "00";
  const ss = valid ? pad2(d.getUTCSeconds()) : "00";

  const dotIdx = asset.fileName.lastIndexOf(".");
  const stem = dotIdx > 0 ? asset.fileName.slice(0, dotIdx) : asset.fileName;
  const ext = dotIdx > 0 ? asset.fileName.slice(dotIdx) : "";

  const camera = clean(asset.exif?.cameraModel || "") || "Camera";
  const lens = clean(asset.exif?.lensModel || "") || "Lens";
  const species = clean(asset.speciesName || asset.speciesFamily || "") || "Photo";
  const subject = clean(asset.subjectCategory || "") || "General";

  let out = template
    .replace(/\{YYYY\}/g, yyyy)
    .replace(/\{MM\}/g, mm)
    .replace(/\{DD\}/g, dd)
    .replace(/\{HH\}/g, hh)
    .replace(/\{mm\}/g, mi)
    .replace(/\{ss\}/g, ss)
    .replace(/\{Camera\}/g, camera)
    .replace(/\{Lens\}/g, lens)
    .replace(/\{Species\}/g, species)
    .replace(/\{Subject\}/g, subject)
    .replace(/\{Original\}/g, clean(stem) || "photo");

  out = out.replace(/\{Seq(?::([^}]+))?\}/g, (_m, padStr?: string) => {
    const width = padStr ? Math.min(8, Math.max(1, padStr.length)) : 4;
    return String(seq).padStart(width, "0");
  });

  const safe = clean(out) || `${clean(stem) || "photo"}_${String(seq).padStart(4, "0")}`;
  return `${safe}${ext}`;
}
