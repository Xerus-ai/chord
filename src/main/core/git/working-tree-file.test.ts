import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { readWorkingTreeFile } from './working-tree-file';

// devstation-tv8n.261: these contents are uploaded to teammates, so a linked
// folder at any level must neither be read through nor stop the capture.
describe('readWorkingTreeFile', () => {
  let root: string;
  let repo: string;
  let outside: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-working-tree-file-'));
    repo = path.join(root, 'repo');
    outside = path.join(root, 'outside');
    fs.mkdirSync(path.join(repo, 'a'), { recursive: true });
    fs.mkdirSync(path.join(outside, 'b', 'c'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'b', 'c', 'secret.txt'), 'token');
  });

  afterEach(() => {
    removeDirSync(root);
  });

  function linkFolder(target: string, folder: string): void {
    fs.symlinkSync(target, path.join(repo, folder), 'junction');
  }

  it('returns the bytes of a file in nested folders', async () => {
    fs.mkdirSync(path.join(repo, 'a', 'b'));
    fs.writeFileSync(path.join(repo, 'a', 'b', 'notes.txt'), 'hello');

    expect((await readWorkingTreeFile(repo, 'a/b/notes.txt'))?.toString()).toBe('hello');
  });

  it('returns null for a file behind a linked top folder', async () => {
    linkFolder(outside, 'docs');

    expect(await readWorkingTreeFile(repo, 'docs/b/c/secret.txt')).toBeNull();
  });

  it('returns null for a file behind a linked folder in the middle', async () => {
    linkFolder(path.join(outside, 'b'), 'a/b');

    expect(await readWorkingTreeFile(repo, 'a/b/c/secret.txt')).toBeNull();
  });

  it('returns null when the linked folder holds no such folder', async () => {
    linkFolder(outside, 'docs');

    expect(await readWorkingTreeFile(repo, 'docs/gone/notes.txt')).toBeNull();
  });

  it('reads the files of a checkout that is itself opened through a link', async () => {
    fs.writeFileSync(path.join(repo, 'a', 'notes.txt'), 'hello');
    const linkedRepo = path.join(root, 'linked-repo');
    fs.symlinkSync(repo, linkedRepo, 'junction');

    expect((await readWorkingTreeFile(linkedRepo, 'a/notes.txt'))?.toString()).toBe('hello');
  });

  it('still reports a missing file of the checkout itself', async () => {
    await expect(readWorkingTreeFile(repo, 'a/missing.txt')).rejects.toThrow('ENOENT');
  });
});
