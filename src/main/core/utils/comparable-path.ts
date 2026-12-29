import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { foldPathCase } from '@main/utils/path-containment';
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
 * Two spellings of one folder must match where the platform ignores case (`foldPathCase`), and a
 * Windows folder can also be named by its short name. `platform` is the one the paths belong to,
 * this host by default: a path recorded on Windows compares as Windows wherever it is read.
 */
export function comparablePath(
  folder: string,
  platform: NodeJS.Platform = process.platform
): string {
  const { resolve } = platform === 'win32' ? path.win32 : path.posix;
  const resolved = resolve(folder);
  const onThisDisk = platform === 'win32' && process.platform === 'win32';
  return foldPathCase(onThisDisk ? expandShortNames(resolved) : resolved, platform);
}

/** `comparablePath` of the folder itself, whichever link or spelling names it; as given when it is gone. */
export function comparableRealPath(folder: string): string {
  return comparablePath(existsSync(folder) ? realpathSync.native(folder) : folder);
}
