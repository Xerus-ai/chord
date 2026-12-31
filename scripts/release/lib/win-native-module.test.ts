import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findNodePtyFault, packagedNodePty, PATCH_MARKER } from './win-native-module.ts';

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

describe('packagedNodePty', () => {
  it("is in the folder electron-builder unpacks that arch's app to", () => {
    const inApp = join('resources', 'app.asar.unpacked', 'node_modules', 'node-pty');

    expect(packagedNodePty('release', 'x64')).toBe(join('release', 'win-unpacked', inApp));
    expect(packagedNodePty('release', 'arm64')).toBe(join('release', 'win-arm64-unpacked', inApp));
  });
});
