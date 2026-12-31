import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AfterPackContext } from 'electron-builder';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import canaryConfig from '../../../electron-builder.canary.config.ts';
import stableConfig from '../../../electron-builder.config.ts';
import { findNodePtyFault, PATCH_MARKER } from './win-native-module.ts';

const NODE_PTY = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'node_modules',
  'node-pty'
);

/**
 * A Windows release ships node-pty as built from the patched source (devstation-tv8n.285).
 * node-pty itself falls back to the unpatched prebuilt binary without a word when its own build is
 * missing or does not load.
 */
describe('findNodePtyFault', () => {
  let moduleDir: string;
  let binary: string;

  beforeEach(() => {
    moduleDir = mkdtempSync(join(tmpdir(), 'chord-node-pty-'));
    binary = join(moduleDir, 'build', 'Release', 'conpty.node');
    mkdirSync(dirname(binary), { recursive: true });
  });
  afterEach(() => rmSync(moduleDir, { recursive: true, force: true }));

  it('names a build that is missing', () => {
    expect(findNodePtyFault(moduleDir, { load: false })).toContain('is missing');
  });

  it("names node-pty's own prebuilt binary as unpatched", () => {
    copyFileSync(join(NODE_PTY, 'prebuilds', 'win32-x64', 'conpty.node'), binary);

    expect(findNodePtyFault(moduleDir, { load: false })).toContain('without the patch');
  });

  it('names a build that does not load', () => {
    writeFileSync(binary, `not a library, but it says ${PATCH_MARKER}`);

    expect(findNodePtyFault(moduleDir, { load: true })).toContain('does not load');
  });

  it.runIf(process.platform === 'win32')('accepts the build of this install', () => {
    expect(findNodePtyFault(NODE_PTY, { load: true })).toBe(null);
  });
});

/** The hook electron-builder runs after packing an app, for a release and for `package:win` alike. */
describe.each([
  ['stable', stableConfig],
  ['canary', canaryConfig],
])('the %s package', (_channel, config) => {
  let appOutDir: string;
  let nodePty: string;

  const pack = (electronPlatformName: string) => {
    if (typeof config.afterPack !== 'function') throw new Error('no afterPack hook');
    return config.afterPack({ appOutDir, electronPlatformName } as AfterPackContext);
  };

  beforeEach(() => {
    appOutDir = mkdtempSync(join(tmpdir(), 'chord-packed-'));
    nodePty = join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty');
    mkdirSync(join(nodePty, 'build', 'Release'), { recursive: true });
  });
  afterEach(() => rmSync(appOutDir, { recursive: true, force: true }));

  it('fails for Windows without the patched node-pty', async () => {
    await expect(async () => pack('win32')).rejects.toThrow('conpty.node is missing');
  });

  it('fails for Windows with the prebuilt binaries node-pty falls back to', async () => {
    writeFileSync(join(nodePty, 'build', 'Release', 'conpty.node'), PATCH_MARKER);
    mkdirSync(join(nodePty, 'prebuilds'));

    await expect(async () => pack('win32')).rejects.toThrow('prebuilds');
  });

  it('leaves the other platforms alone', async () => {
    await expect((async () => pack('darwin'))()).resolves.toBeUndefined();
  });
});
