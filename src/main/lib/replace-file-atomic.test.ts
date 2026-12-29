import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replaceFileIfUnchanged } from './replace-file-atomic';

const isWindows = process.platform === 'win32';

describe('replaceFileIfUnchanged', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-replace-atomic-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('creates the file when it is expected to be absent, leaving no temp file', async () => {
    const file = path.join(dir, 'config.json');

    const replaced = await replaceFileIfUnchanged(file, undefined, '{"a":1}');

    expect(replaced).toBe(true);
    expect(await fs.readFile(file, 'utf-8')).toBe('{"a":1}');
    expect(await fs.readdir(dir)).toEqual(['config.json']);
  });

  it('replaces the file when it still holds the expected content', async () => {
    const file = path.join(dir, 'config.json');
    await fs.writeFile(file, 'old');

    const replaced = await replaceFileIfUnchanged(file, 'old', 'new');

    expect(replaced).toBe(true);
    expect(await fs.readFile(file, 'utf-8')).toBe('new');
    expect(await fs.readdir(dir)).toEqual(['config.json']);
  });

  it.runIf(!isWindows)(
    'swaps the file whole: a reader of the old one still sees all of it',
    async () => {
      const file = path.join(dir, 'config.json');
      await fs.writeFile(file, 'old content');
      const reader = await fs.open(file, 'r');
      try {
        await replaceFileIfUnchanged(file, 'old content', 'new');
        expect(await reader.readFile('utf-8')).toBe('old content');
      } finally {
        await reader.close();
      }
    }
  );

  it('refuses and leaves the file alone when its content changed', async () => {
    const file = path.join(dir, 'config.json');
    await fs.writeFile(file, 'written by another process');

    const replaced = await replaceFileIfUnchanged(file, 'old', 'new');

    expect(replaced).toBe(false);
    expect(await fs.readFile(file, 'utf-8')).toBe('written by another process');
    expect(await fs.readdir(dir)).toEqual(['config.json']);
  });

  it('refuses when the file appeared after it was read as absent', async () => {
    const file = path.join(dir, 'config.json');
    await fs.writeFile(file, 'created meanwhile');

    const replaced = await replaceFileIfUnchanged(file, undefined, 'new');

    expect(replaced).toBe(false);
    expect(await fs.readFile(file, 'utf-8')).toBe('created meanwhile');
  });

  it.runIf(!isWindows)('keeps the mode of the file it replaces', async () => {
    const file = path.join(dir, 'secret.json');
    await fs.writeFile(file, 'old');
    await fs.chmod(file, 0o600);

    await replaceFileIfUnchanged(file, 'old', 'new');

    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  it.runIf(!isWindows)('writes through a symlink and keeps the link', async () => {
    const target = path.join(dir, 'dotfiles-config.json');
    const link = path.join(dir, 'config.json');
    await fs.writeFile(target, 'old');
    await fs.symlink(target, link);

    const replaced = await replaceFileIfUnchanged(link, 'old', 'new');

    expect(replaced).toBe(true);
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(target, 'utf-8')).toBe('new');
  });

  it.runIf(!isWindows)(
    'reports the original error when removing the temp file fails too',
    async () => {
      // The target's name fits the 255-byte limit; the longer temp name does not, so both the
      // write and the cleanup of the temp file fail with a real error.
      const file = path.join(dir, 'x'.repeat(250));
      await fs.writeFile(file, 'old');

      const error = await replaceFileIfUnchanged(file, 'old', 'new').catch((err: unknown) => err);

      expect(error).toBeInstanceOf(AggregateError);
      const [cause, cleanup] = (error as AggregateError).errors;
      expect(cause).toMatchObject({ code: 'ENAMETOOLONG', syscall: 'open' });
      expect(cleanup).toMatchObject({ code: 'ENAMETOOLONG' });
      expect(await fs.readFile(file, 'utf-8')).toBe('old');
    }
  );
});
