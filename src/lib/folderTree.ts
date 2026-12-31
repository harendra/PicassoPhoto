import type { Asset, LibraryFolder } from "../types";

export interface SubfolderNode {
  path: string;
  name: string;
  assetCount: number;
  directCount: number;
  subfolderCount: number;
  coverAsset?: Asset;
}

export interface BreadcrumbSegment {
  label: string;
  path: string;
}

/** Normalize Windows (`\`) and POSIX (`/`) paths while preserving drive roots (`D:/`) and UNC prefixes (`//host/share`). */
export function normalizePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const isUnc = trimmed.startsWith("\\\\") || trimmed.startsWith("//");
  let s = trimmed.replace(/\\/g, "/");
  if (isUnc) {
    s = "//" + s.slice(2).replace(/\/+/g, "/");
  } else {
    s = s.replace(/\/+/g, "/");
  }
  if (s.length > 1 && !/^[A-Za-z]:\/$/.test(s)) {
    s = s.replace(/\/+$/, "");
  }
  return s;
}

/** Case-insensitive comparison key for Windows / UNC paths, case-sensitive for POSIX paths. */
export function pathCompareKey(normalized: string): string {
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//")) {
    return normalized.toLowerCase();
  }
  return normalized;
}

/** Return the immediate parent directory of a normalized file path. */
export function getParentDir(normalizedFilePath: string): string {
  const idx = normalizedFilePath.lastIndexOf("/");
  if (idx < 0) return "";
  if (idx === 0) return "/";
  if (idx === 2 && /^[A-Za-z]:\//.test(normalizedFilePath)) {
    return normalizedFilePath.slice(0, 3);
  }
  return normalizedFilePath.slice(0, idx);
}

/** True ONLY if the asset sits directly inside `activeFolderPath` (not inside any nested subfolder). */
export function isDirectChildAsset(assetFilePath: string, activeFolderPath: string): boolean {
  const activeNorm = normalizePath(activeFolderPath);
  if (!activeNorm) return false;
  const parentNorm = getParentDir(normalizePath(assetFilePath));
  return pathCompareKey(parentNorm) === pathCompareKey(activeNorm);
}

/** Discover immediate child subfolders under `activeFolderPath` from indexed assets in that library folder. */
export function getImmediateSubfolders(folderAssets: Asset[], activeFolderPath: string): SubfolderNode[] {
  const baseNorm = normalizePath(activeFolderPath);
  if (!baseNorm) return [];
  const baseKey = pathCompareKey(baseNorm);
  const basePrefixKey = baseKey.endsWith("/") ? baseKey : `${baseKey}/`;
  const basePrefixDisplay = baseNorm.endsWith("/") ? baseNorm : `${baseNorm}/`;

  const map = new Map<
    string,
    {
      path: string;
      name: string;
      assetCount: number;
      directCount: number;
      childSubfolders: Set<string>;
      coverAsset?: Asset;
    }
  >();

  for (const asset of folderAssets) {
    if (asset.isTrashed) continue;
    const normFile = normalizePath(asset.filePath);
    const keyFile = pathCompareKey(normFile);
    if (!keyFile.startsWith(basePrefixKey)) continue;

    const relDisplay = normFile.slice(basePrefixDisplay.length);
    const slashIdx = relDisplay.indexOf("/");
    if (slashIdx < 0) continue; // Asset is directly inside activeFolderPath, not in a subfolder

    const childName = relDisplay.slice(0, slashIdx);
    if (!childName) continue;
    const childPath = `${basePrefixDisplay}${childName}`;
    const childKey = pathCompareKey(childPath);

    const rest = relDisplay.slice(slashIdx + 1);
    const nextSlash = rest.indexOf("/");

    let entry = map.get(childKey);
    if (!entry) {
      entry = {
        path: childPath,
        name: childName,
        assetCount: 0,
        directCount: 0,
        childSubfolders: new Set<string>(),
        coverAsset: undefined,
      };
      map.set(childKey, entry);
    }

    entry.assetCount += 1;
    if (nextSlash < 0) {
      entry.directCount += 1;
    } else {
      const subName = rest.slice(0, nextSlash);
      if (subName) entry.childSubfolders.add(pathCompareKey(subName));
    }

    // Prefer a non-video thumbnail as folder cover
    if (!entry.coverAsset || (entry.coverAsset.mediaType === "video" && asset.mediaType !== "video")) {
      entry.coverAsset = asset;
    }
  }

  return Array.from(map.values())
    .map((e) => ({
      path: e.path,
      name: e.name,
      assetCount: e.assetCount,
      directCount: e.directCount,
      subfolderCount: e.childSubfolders.size,
      coverAsset: e.coverAsset,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

/** Build clickable breadcrumbs from the active LibraryFolder root down to `activeSubfolderPath`. */
export function buildBreadcrumbs(rootFolder: LibraryFolder, activeSubfolderPath: string | null): BreadcrumbSegment[] {
  const rootNorm = normalizePath(rootFolder.rootPath);
  const crumbs: BreadcrumbSegment[] = [{ label: rootFolder.name, path: rootNorm }];
  if (!activeSubfolderPath) return crumbs;

  const activeNorm = normalizePath(activeSubfolderPath);
  const rootKey = pathCompareKey(rootNorm);
  const activeKey = pathCompareKey(activeNorm);
  if (activeKey === rootKey) return crumbs;

  const rootPrefixKey = rootKey.endsWith("/") ? rootKey : `${rootKey}/`;
  const rootPrefixDisplay = rootNorm.endsWith("/") ? rootNorm : `${rootNorm}/`;
  if (!activeKey.startsWith(rootPrefixKey)) return crumbs;

  const rel = activeNorm.slice(rootPrefixDisplay.length);
  const parts = rel.split("/").filter(Boolean);
  let cur = rootPrefixDisplay;
  for (let i = 0; i < parts.length; i++) {
    cur = i === 0 ? `${rootPrefixDisplay}${parts[i]}` : `${cur}/${parts[i]}`;
    crumbs.push({ label: parts[i], path: cur });
  }
  return crumbs;
}
