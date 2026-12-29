import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { simulatePlatform, type SimulatedPlatform } from '../_testing/simulated-platform';

/**
 * "Open in" on Windows, through the real controller: a folder's name reaches
 * the editor as one argument, whatever characters it holds, and only a program
 * on PATH is started. The first suite runs on POSIX against stub programs; the
 * second needs a real cmd.exe and is win32-only. `electron` is the test
 * keychain, the database real SQLite.
 */
vi.mock('electron', () => import('@main/core/account/_testing/test-keychain-electron'));

vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { appController } = await import('../controller');

const isWindows = process.platform === 'win32';

describe.skipIf(isWindows)('openIn on a simulated Windows', () => {
  let windows: SimulatedPlatform;
  beforeEach(() => {
    windows = simulatePlatform('win32');
  });
  afterEach(() => {
    windows.restore();
  });

  async function launch() {
    return vi.waitFor(() => {
      const record = windows.launched();
      if (!record) throw new Error('nothing was launched');
      return record;
    });
  }

  it('starts an editor program with the folder as one argument', async () => {
    windows.install('idea64.exe');
    const folder = windows.createFolder('R&D and more');

    expect(await appController.openIn({ app: 'intellij-idea', path: folder })).toEqual({
      success: true,
    });
    expect(await launch()).toEqual({ program: 'idea64.exe', cwd: homedir(), args: [folder] });
  });

  it('starts a .cmd launcher through cmd.exe with the folder name escaped', async () => {
    windows.install('code.cmd');
    const folder = windows.createFolder('R&D');

    expect(await appController.openIn({ app: 'vscode', path: folder })).toEqual({ success: true });
    const { program, args } = await launch();
    expect(program).toBe('comspec.exe');
    expect(args).toEqual([
      `/d /s /c ""${join(windows.bin, 'code.cmd')}" ^^^"${folder.replace('&', '^^^&')}^^^""`,
    ]);
  });

  it('opens the second program of an editor when only that one is installed', async () => {
    windows.install('code-insiders.exe');
    const folder = windows.createFolder('repo');

    expect(await appController.openIn({ app: 'vscode', path: folder })).toEqual({ success: true });
    expect((await launch()).program).toBe('code-insiders.exe');
  });

  it('never starts a program that only the opened folder holds', async () => {
    const folder = windows.createFolder('repo');
    for (const name of ['idea64.exe', 'idea64', 'idea', 'wt', 'wt.exe', 'cmd', 'cmd.exe']) {
      windows.install(name, folder);
    }

    for (const app of ['intellij-idea', 'terminal'] as const) {
      const result = await appController.openIn({ app, path: folder });
      expect(result.success).toBe(false);
    }
    expect(windows.launched()).toBeNull();
  });

  it('names the programs it looked for when none is installed', async () => {
    const folder = windows.createFolder('repo');

    expect(await appController.openIn({ app: 'vscode', path: folder })).toEqual({
      success: false,
      error: 'VS Code is not installed: found none of code, code-insiders on PATH',
    });
  });

  it('refuses a folder that no longer exists', async () => {
    windows.install('idea64.exe');
    const result = await appController.openIn({
      app: 'intellij-idea',
      path: join(windows.bin, 'gone'),
    });

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('ENOENT') });
    expect(windows.launched()).toBeNull();
  });

  it('refuses a file, which Explorer would run instead of show', async () => {
    windows.install('explorer.exe');
    const file = join(windows.createFolder('repo'), 'setup.bat');
    writeFileSync(file, '');

    expect(await appController.openIn({ app: 'finder', path: file })).toEqual({
      success: false,
      error: `Not a folder: ${file}`,
    });
    expect(windows.launched()).toBeNull();
  });

  it('gives Windows Terminal a folder with a semicolon as one folder', async () => {
    windows.install('wt.exe');
    // The bare name, as an app execution alias is started.
    windows.install('wt');
    const folder = windows.createFolder('a;b');

    expect(await appController.openIn({ app: 'terminal', path: folder })).toEqual({
      success: true,
    });
    // `wt` reads a bare `;` as the end of a command and `\;` as the character.
    expect((await launch()).args).toEqual(['-d', folder.replace(';', '\\;')]);
  });

  it('opens a cmd window in the folder when Windows Terminal is missing', async () => {
    windows.install('cmd.exe');
    const folder = windows.createFolder('R&D');

    expect(await appController.openIn({ app: 'terminal', path: folder })).toEqual({
      success: true,
    });
    expect(await launch()).toEqual({ program: 'cmd.exe', cwd: folder, args: ['/c', 'start'] });
  });
});

// win32-only: needs a real cmd.exe and a real batch launcher.
describe.runIf(isWindows)('openIn on Windows', () => {
  let base: string;
  let savedPath: string | undefined;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'chord-open-in-'));
    savedPath = process.env.PATH;
  });
  afterEach(() => {
    process.env.PATH = savedPath;
    // The launched cmd.exe has written its answer, and may sit in the folder a moment longer.
    removeDirSync(base);
  });

  it.each(['a b', 'a&md pwned&rem', "it's", '100%'])(
    'hands %j to a .cmd launcher as one argument',
    async (name) => {
      const bin = join(base, 'bin');
      const out = join(base, 'out.json');
      const folder = join(base, name);
      mkdirSync(bin);
      mkdirSync(folder);
      const echo = join(bin, 'echo.js');
      writeFileSync(
        echo,
        `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\n`
      );
      writeFileSync(join(bin, 'code.cmd'), `@"${process.execPath}" "${echo}" %*\r\n`);
      process.env.PATH = `${bin}${delimiter}${savedPath ?? ''}`;

      expect(await appController.openIn({ app: 'vscode', path: folder })).toEqual({
        success: true,
      });
      const launched = await vi.waitFor(
        () => JSON.parse(readFileSync(out, 'utf8')) as { args: string[]; cwd: string },
        { timeout: 10_000 }
      );
      expect(launched.args).toEqual([folder]);
      expect(existsSync(join(launched.cwd, 'pwned'))).toBe(false);
      expect(existsSync(join(folder, 'pwned'))).toBe(false);
    },
    30_000
  );
});
