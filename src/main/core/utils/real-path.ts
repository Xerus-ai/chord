import { realpathSync } from 'node:fs';

/** Nothing is at the path. Any other error means it could not be read, which is not an answer. */
export function isMissingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * `path` as the disk names it, links and Windows short names resolved, or null when nothing is
 * there. Pass `realpathSync` as `resolve` to follow links only.
 */
export function realPathOrNull(
  path: string,
  resolve: (path: string) => string = realpathSync.native
): string | null {
  try {
    return resolve(path);
  } catch (error) {
    if (isMissingPath(error)) return null;
    throw error;
  }
}
