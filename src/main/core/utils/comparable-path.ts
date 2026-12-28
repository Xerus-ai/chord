import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { foldPathCase } from '@main/utils/path-containment';

/**
 * Two spellings of one folder must match where the platform ignores case
 * (`foldPathCase`).
 * `platform` is the one the paths belong to, this host by default: a path
 * recorded on Windows compares as Windows wherever it is read.
 */
export function comparablePath(
  folder: string,
  platform: NodeJS.Platform = process.platform
): string {
  const { resolve } = platform === 'win32' ? path.win32 : path.posix;
  return foldPathCase(resolve(folder), platform);
}

/** `comparablePath` of the folder itself, whichever link or spelling names it; as given when it is gone. */
export function comparableRealPath(folder: string): string {
  return comparablePath(existsSync(folder) ? realpathSync.native(folder) : folder);
}
