import path from 'node:path';
import { realPathOrNull } from './real-path';

/**
 * `folder` with its Windows short names (`C:\\Users\\RUNNER~1`) spelled out, as git prints them.
 * Only the disk knows a short name's long one, so the part of the path that is gone keeps its
 * spelling. A path with no short name is never looked up. A folder that cannot be read throws: the
 * deletion guards compare the result, and a wrong spelling would let a repository be removed.
 */
export function expandShortNames(folder: string): string {
  if (!/~\d/.test(folder)) return folder;
  let existing = folder;
  for (;;) {
    const real = realPathOrNull(existing);
    if (real !== null) return path.join(real, path.relative(existing, folder));
    const parent = path.dirname(existing);
    if (parent === existing) return folder;
    existing = parent;
  }
}

/**
 * Windows paths are case-insensitive, and a folder there can also be named by its short name;
 * two spellings of one folder must match. `platform` is the one the paths belong to, this host
 * by default: a path recorded on Windows compares as Windows wherever it is read.
 */
export function comparablePath(
  folder: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== 'win32') return path.posix.resolve(folder);
  const resolved = path.win32.resolve(folder);
  return (process.platform === 'win32' ? expandShortNames(resolved) : resolved).toLowerCase();
}
