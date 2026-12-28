import { realpathSync } from 'node:fs';
import { normalize, sep } from 'node:path';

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

/**
 * `roots` as the disk names them, for `isPathInside` against real paths. A root spelled inside
 * another adds nothing and is dropped: resolved, a folder the repository links elsewhere would
 * otherwise become a root of its own. One that cannot be resolved (moved, or on a disconnected
 * drive) contains nothing.
 */
export function realRoots(roots: string[]): string[] {
  const outermost = roots.filter(
    (root) => !roots.some((other) => isPathInside(other, root) && !isPathInside(root, other))
  );
  return outermost.flatMap((root) => {
    try {
      return [realpathSync.native(root)];
    } catch {
      return [];
    }
  });
}

/**
 * Containment after resolving symlinks on both sides, so a link inside `root`
 * that points elsewhere does not pass. Both paths must exist; a missing one
 * throws ENOENT for the caller to map to its own 404.
 */
export function isRealPathInside(root: string, candidate: string): boolean {
  return isPathInside(realpathSync.native(root), realpathSync.native(candidate));
}
