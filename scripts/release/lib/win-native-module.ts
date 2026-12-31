import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { Arch, type AfterPackContext } from 'electron-builder';

/** What `patches/node-pty@1.1.0.patch` makes the native module export, and nothing else does. */
export const PATCH_MARKER = 'ptyHandlesLocked';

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
    createRequire(binary)(binary);
    return null;
  } catch (error) {
    return `${binary} does not load: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * electron-builder's `afterPack` hook: no Windows package leaves without the patched node-pty, or
 * with the prebuilt binaries node-pty would run instead of it. Without those, a patched build that
 * does not load on a user's machine is an error they see, not the crash back again.
 */
export function requirePatchedNodePty(context: AfterPackContext): void {
  if (context.electronPlatformName !== 'win32') return;
  const modules = join(context.appOutDir, 'resources', 'app.asar.unpacked', 'node_modules');
  const nodePty = join(modules, 'node-pty');
  const load = process.platform === 'win32' && Arch[context.arch] === process.arch;
  const prebuilds = join(nodePty, 'prebuilds');
  const fault = existsSync(prebuilds)
    ? `${prebuilds} is packed`
    : findNodePtyFault(nodePty, { load });
  if (fault) throw new Error(`The packaged app would not run the patched node-pty: ${fault}`);
}
