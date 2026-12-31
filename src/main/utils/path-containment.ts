import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix, resolve, win32 } from 'node:path';
import { isMissingPath } from '@main/core/utils/real-path';

/**
 * Whether a path is inside a root: the one place main decides it.
 *
 * Windows and macOS default to case-insensitive filesystems, so `/Site` and
 * `/site` are one directory there; on Linux they are two, and folding case
 * would let `../Site/x` out of `/site`. `platform` is the one the paths belong
 * to, this host by default.
 */
export function foldPathCase(path: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path;
}

function toSegments(path: string, platform: NodeJS.Platform): string[] {
  const absolute = platform === 'win32' ? win32.resolve(path) : posix.resolve(path);
  return absolute.split(platform === 'win32' ? '\\' : '/').filter(Boolean);
}

/**
 * `candidate` relative to `root`, spelled as `candidate` spells it: '' for the
 * root itself, null for a path outside it. Whole names are compared, so
 * `..notes.md` is a file in the root and `/repo2` is not inside `/repo`.
 */
export function relativeInside(
  root: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const rootSegments = toSegments(root, platform);
  const segments = toSegments(candidate, platform);
  const inside =
    segments.length >= rootSegments.length &&
    rootSegments.every(
      (segment, i) => foldPathCase(segment, platform) === foldPathCase(segments[i], platform)
    );
  if (!inside) return null;
  return segments.slice(rootSegments.length).join(platform === 'win32' ? '\\' : '/');
}

/** Lexical containment: `candidate` is `root` or sits below it after normalisation. */
export function isPathInside(
  root: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return relativeInside(root, candidate, platform) !== null;
}

/**
 * Containment after resolving links on both sides, so a link inside `root`
 * that points elsewhere does not pass. Both paths must exist; a missing one
 * throws ENOENT for the caller to map to its own 404.
 */
export function isRealPathInside(root: string, candidate: string): boolean {
  return isPathInside(realpathSync.native(root), realpathSync.native(candidate));
}

/** A link that leads to itself, or a name longer than the disk allows: nothing can be at such a path. */
function isImpossiblePath(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ELOOP' || code === 'ENAMETOOLONG';
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
}

/**
 * Where a path that may not exist yet would land: the links on the part that
 * exists resolved, the rest appended. Null when it lands nowhere, because a link
 * on the way has no target or nothing can be at the path; a caller treats such a
 * path as outside. A folder that cannot be read throws the disk's own error.
 */
export function resolveRealTarget(path: string): string | null {
  const missing: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(realpathSync.native(current), ...missing);
    } catch (error) {
      if (isImpossiblePath(error)) return null;
      if (!isMissingPath(error)) throw error;
    }
    if (isLink(current)) return null;
    const parent = dirname(current);
    if (parent === current) return join(current, ...missing);
    missing.unshift(basename(current));
    current = parent;
  }
}

/** `isRealPathInside` for paths that may not exist yet, such as a file about to be written. */
export function resolvesInside(root: string, candidate: string): boolean {
  const realRoot = resolveRealTarget(root);
  const realCandidate = resolveRealTarget(candidate);
  return realRoot !== null && realCandidate !== null && isPathInside(realRoot, realCandidate);
}
