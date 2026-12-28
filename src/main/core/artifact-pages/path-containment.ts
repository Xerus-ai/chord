import { realpathSync } from 'node:fs';
import { dirname, normalize, sep } from 'node:path';

/**
 * Windows and macOS default to case-insensitive filesystems, so `/Site` and
 * `/site` are one directory there; on Linux they are two, and a
 * case-insensitive comparison would let `../Site/x` out of `/site`.
 */
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';

function comparable(path: string): string {
  const trimmed = normalize(path).replace(/[\\/]+$/, '');
  return CASE_INSENSITIVE_FS ? trimmed.toLowerCase() : trimmed;
}

/** Lexical containment: `candidate` is `root` or sits below it after normalisation. */
export function isPathInside(root: string, candidate: string): boolean {
  const normalizedRoot = comparable(root);
  const normalizedCandidate = comparable(candidate);
  return (
    normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(normalizedRoot + sep)
  );
}

/** `path` as the disk names it, or null when it cannot be resolved (moved, or on a lost drive). */
export function realPathOrNull(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** Whether a folder above `path` is one of `folders`, all real paths, however `path` is spelled. */
function isBelowOneOf(folders: string[], path: string): boolean {
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const real = realPathOrNull(parent);
    if (real !== null && folders.includes(real)) return true;
    if (dirname(parent) === parent) return false;
  }
}

/**
 * `roots` as the disk names them, for `isPathInside` against real paths. A root inside another
 * adds nothing and is dropped: resolved, a folder the repository links elsewhere would otherwise
 * become a root of its own. One that cannot be resolved contains nothing.
 */
export function realRoots(roots: string[]): string[] {
  const resolved = roots.flatMap((root) => realPathOrNull(root) ?? []);
  return roots.flatMap((root) =>
    isBelowOneOf(resolved, root) ? [] : (realPathOrNull(root) ?? [])
  );
}

/**
 * Containment after resolving symlinks on both sides, so a link inside `root`
 * that points elsewhere does not pass. Both paths must exist; a missing one
 * throws ENOENT for the caller to map to its own 404.
 */
export function isRealPathInside(root: string, candidate: string): boolean {
  return isPathInside(realpathSync.native(root), realpathSync.native(candidate));
}
