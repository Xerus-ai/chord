import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

/** What `patches/node-pty@1.1.0.patch` makes the native module export, and nothing else does. */
export const PATCH_MARKER = 'ptyHandlesLocked';

/** node-pty's folder in the app electron-builder packed for one Windows arch. */
export function packagedNodePty(releaseDir: string, arch: string): string {
  const appDir = arch === 'x64' ? 'win-unpacked' : `win-${arch}-unpacked`;
  return join(releaseDir, appDir, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty');
}

/**
 * What is wrong with node-pty's own build in `moduleDir`; null when it is there and patched.
 * node-pty says nothing when that build is missing or does not load: it takes the prebuilt binary
 * npm ships, which ends the app when two terminals exit together (devstation-tv8n.285).
 * `load` also loads it, which only works on the platform and arch it was built for.
 */
export function findNodePtyFault(moduleDir: string, { load }: { load: boolean }): string | null {
  const binary = resolve(moduleDir, 'build', 'Release', 'conpty.node');
  if (!existsSync(binary)) return `${binary} is missing`;
  if (!readFileSync(binary).includes(PATCH_MARKER)) return `${binary} was built without the patch`;
  if (!load) return null;
  try {
    createRequire(import.meta.url)(binary);
    return null;
  } catch (error) {
    return `${binary} does not load: ${error instanceof Error ? error.message : String(error)}`;
  }
}
