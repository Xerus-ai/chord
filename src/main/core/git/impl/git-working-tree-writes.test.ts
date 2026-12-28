import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { LocalFileSystem } from '@main/core/fs/impl/local-fs';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { discardWorkItemFileChanges } from '@main/core/work-items/file-revert';
import { readChangedFiles } from '@main/core/work-items/work-item-git-reads';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { enqueueRepoIndexOp } from '../git-index-queue';
import { commit } from './git-remote-ops';
import { GitService } from './git-service';

/**
 * The rail's Source Control (`rpc.git.*`, `GitService`) and the Changes tab
 * (`rpc.workItems.*`) work on one checkout. They must take turns at its index
 * and agree on what a file's change is. Real repositories throughout.
 */
describe('GitService beside the Changes tab on one checkout', () => {
  let root: string;
  let repo: string;
  let service: GitService;

  function git(...args: string[]): string {
    return execFileSync(GIT_EXECUTABLE, args, { cwd: repo, encoding: 'utf8' });
  }
  const file = (name: string) => path.join(repo, name);
  const lines = (name: string) => fs.readFileSync(file(name), 'utf8').trim();
  const status = () => git('-c', 'core.quotepath=false', 'status', '--porcelain').trimEnd();

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-working-tree-writes-'));
    const remote = path.join(root, 'remote.git');
    repo = path.join(root, 'repo');
    execFileSync(GIT_EXECUTABLE, ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync(GIT_EXECUTABLE, ['init', '-q', '-b', 'main', repo]);
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Chord Test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.autocrlf', 'false');
    for (const name of ['a.txt', 'b.txt', 'café.txt']) fs.writeFileSync(file(name), 'base\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('remote', 'add', 'origin', remote.replaceAll(path.sep, '/'));
    git('push', '-q', '-u', 'origin', 'main');
    fs.writeFileSync(file('b.txt'), 'base\nsecond\n');
    git('commit', '-q', '-am', 'second');
    const ctx = new LocalExecutionContext({ root: repo });
    service = new GitService(ctx, ctx, new LocalFileSystem(repo));
  });

  afterEach(() => {
    service.dispose();
    removeDirSync(root);
  });

  const writes: Array<[string, () => Promise<unknown>, () => void]> = [
    ['stageFiles', () => service.stageFiles(['a.txt']), () => expect(status()).toBe('M  a.txt')],
    ['stageAllFiles', () => service.stageAllFiles(), () => expect(status()).toBe('M  a.txt')],
    ['revertFiles', () => service.revertFiles(['a.txt']), () => expect(status()).toBe('')],
    ['revertAllFiles', () => service.revertAllFiles(), () => expect(status()).toBe('')],
    ['pull', () => service.pull(), () => expect(git('log', '-1', '--format=%s')).toBe('second\n')],
    ['softReset', () => service.softReset(), () => expect(status()).toBe(' M a.txt\nM  b.txt')],
  ];

  it.each(writes)(
    '%s waits for the write another view has under way',
    async (_name, run, check) => {
      fs.writeFileSync(file('a.txt'), 'edited\n');
      let writing = true;
      // What git does for the whole of any command that writes the index.
      const held = enqueueRepoIndexOp(repo, async () => {
        fs.writeFileSync(file('.git/index.lock'), '');
        await new Promise((resolve) => setTimeout(resolve, 150));
        fs.rmSync(file('.git/index.lock'));
        writing = false;
      });

      const result = await run();

      expect(writing).toBe(false);
      await held;
      if (result !== undefined) expect(result).toMatchObject({ success: true });
      check();
    }
  );

  it.each([
    ['unstageFiles', () => service.unstageFiles(['a.txt'])],
    ['unstageAllFiles', () => service.unstageAllFiles()],
  ])('%s waits for the write another view has under way', async (_name, run) => {
    fs.writeFileSync(file('a.txt'), 'edited\n');
    git('add', 'a.txt');
    const held = enqueueRepoIndexOp(repo, async () => {
      fs.writeFileSync(file('.git/index.lock'), '');
      await new Promise((resolve) => setTimeout(resolve, 150));
      fs.rmSync(file('.git/index.lock'));
    });

    await run();
    await held;

    expect(status()).toBe(' M a.txt');
  });

  it('stages from the rail while the tab restores another file, every time', async () => {
    for (let round = 0; round < 3; round += 1) {
      // Large enough that git still holds the index for the stage when the restore starts.
      fs.writeFileSync(file('a.txt'), `round ${round} `.repeat(3 * 1024 * 1024));
      fs.writeFileSync(file('b.txt'), 'to be restored\n');

      const [, , committed] = await Promise.all([
        service.stageFiles(['a.txt']),
        discardWorkItemFileChanges(repo, 'b.txt'),
        service.commit(`round ${round}`),
      ]);

      expect(committed).toMatchObject({ success: true });
      expect(status()).toBe('');
      expect(lines('b.txt')).toBe('base\nsecond');
    }
  });

  it('reads a checkout whose timestamps all changed without writing its index', async () => {
    for (let i = 0; i < 50; i += 1) fs.writeFileSync(file(`many-${i}.txt`), `${i}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', 'many');

    for (let round = 0; round < 2; round += 1) {
      // As a build or a branch switch leaves them: new timestamps, same contents.
      const touched = new Date(Date.now() - (round + 1) * 60_000);
      for (let i = 0; i < 50; i += 1) fs.utimesSync(file(`many-${i}.txt`), touched, touched);
      const index = fs.statSync(file('.git/index')).mtimeMs;

      await Promise.all([service.getFullStatus(), readChangedFiles(repo)]);

      // A read that rewrote the index held the lock a stage needs.
      expect(fs.statSync(file('.git/index')).mtimeMs).toBe(index);
    }
  });

  it('stops a commit whose hook never ends, and lets the next write through', async () => {
    fs.writeFileSync(file('.git/hooks/pre-commit'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    fs.writeFileSync(file('a.txt'), 'edited\n');
    git('add', 'a.txt');

    const committing = commit(new LocalExecutionContext({ root: repo }), 'never', 500);
    await discardWorkItemFileChanges(repo, 'a.txt');

    expect(await committing).toMatchObject({ success: false, error: { type: 'error' } });
    expect(status()).toBe('');
  });

  it('counts a large new file again once it changed', async () => {
    fs.writeFileSync(file('large.txt'), 'x\n'.repeat(400 * 1024));
    await service.getFullStatus();
    fs.appendFileSync(file('large.txt'), 'x\n');

    const { untracked } = await service.getFullStatus();

    expect(untracked[0]?.additions).toBe(400 * 1024 + 1);
  });

  it('counts the lines of a new file as the Changes tab does', async () => {
    fs.writeFileSync(file('no-final-newline.txt'), 'one\ntwo');
    fs.writeFileSync(file('large.txt'), 'x\n'.repeat(400 * 1024));
    fs.writeFileSync(file('binary.bin'), Buffer.from('a\n\0b\n'));
    fs.writeFileSync(file('café.txt'), 'base\nmore\n');
    fs.mkdirSync(path.join(root, 'elsewhere'));
    fs.symlinkSync(path.join(root, 'elsewhere'), file('link'), 'dir');

    const rail = await service.getFullStatus();
    const tab = await readChangedFiles(repo);

    const additions = Object.fromEntries(
      [...rail.unstaged, ...rail.untracked].map((change) => [change.path, change.additions])
    );
    expect(additions).toEqual({
      'no-final-newline.txt': 2,
      'large.txt': 400 * 1024,
      'binary.bin': 0,
      'café.txt': 1,
      link: 1,
    });
    expect(additions).toEqual(Object.fromEntries(tab.map((change) => [change.name, change.added])));
  });

  it('discards a non-ASCII file back to HEAD, and a staged new file altogether', async () => {
    fs.writeFileSync(file('café.txt'), 'edited\n');
    fs.writeFileSync(file('new.txt'), 'new\n');
    git('add', 'new.txt');

    await service.revertFiles(['café.txt', 'new.txt']);

    expect(lines('café.txt')).toBe('base');
    expect(fs.existsSync(file('new.txt'))).toBe(false);
    expect(status()).toBe('');
  });
});
