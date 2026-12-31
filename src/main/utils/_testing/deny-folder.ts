import { execFileSync } from 'node:child_process';
import { chmodSync } from 'node:fs';

const EVERYONE = '*S-1-1-0';

/** Root reads every folder, whatever its mode: a test that needs a denied one cannot run as root. */
export const CAN_DENY_FOLDER = process.platform === 'win32' || process.getuid?.() !== 0;

/** Takes every right on `folder` away on the real disk; the returned function gives them back. */
export function denyFolder(folder: string): () => void {
  if (process.platform === 'win32') {
    execFileSync('icacls', [folder, '/deny', `${EVERYONE}:(OI)(CI)(F)`]);
    return () => void execFileSync('icacls', [folder, '/remove:d', EVERYONE]);
  }
  chmodSync(folder, 0o000);
  return () => chmodSync(folder, 0o755);
}
