import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { discardWorkItemFileChanges } from '@main/core/work-items/file-revert';
import { readChangedFiles } from '@main/core/work-items/work-item-git-reads';
import { enqueueRepoIndexOp } from '../git-index-queue';
import { commit } from './git-remote-ops';
import type { GitService } from './git-service';
import { createScratchCheckout } from './scratch-checkout';

/**
 * The rail's Source Control (`rpc.git.*`, `GitService`) and the Changes tab
 * (`rpc.workItems.*`) work on one checkout. They must take turns at its index
 * and agree on what a file's change is. Real repositories throughout.
 */
describe('GitService beside the Changes tab on one checkout', () => {
  let checkout: ReturnType<typeof createScratchCheckout>;
  let root: string;
  let repo: string;
  let service: GitService;
  const git = (...args: string[]) => checkout.git(...args);
  const file = (name: string) => checkout.file(name);
  const lines = (name: string) => checkout.lines(name);
  const status = () => checkout.status();

  beforeEach(() => {
    checkout = createScratchCheckout();
    ({ root, repo, service } = checkout);
  });

  afterEach(() => checkout.dispose());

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

  // A pull that skips its own download does it while holding up every stage and commit.
  it('pull reports a git failure at once instead of queueing for the index', async () => {
    let release = () => {};
    const held = enqueueRepoIndexOp(repo, () => new Promise<void>((done) => (release = done)));
    fs.writeFileSync(file('.git/config'), '[broken');
    try {
      const waited = new Promise((resolve) => setTimeout(resolve, 5_000, 'still waiting'));
      expect(await Promise.race([service.pull(), waited])).toMatchObject({
        success: false,
        error: { type: 'error', message: expect.stringContaining('bad config') },
      });
    } finally {
      release();
      await held;
    }
  });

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

  it('says when it could not unstage', async () => {
    fs.writeFileSync(file('a.txt'), 'edited\n');
    git('add', 'a.txt');
    fs.writeFileSync(file('.git/index.lock'), '');

    await expect(service.unstageAllFiles()).rejects.toThrow('index.lock');
    await expect(service.unstageFiles(['a.txt'])).rejects.toThrow('index.lock');

    fs.rmSync(file('.git/index.lock'));
    expect(status()).toBe('M  a.txt');
  });

  it('unstages, and discards everything, in a repository without commits', async () => {
    git('checkout', '-q', '--orphan', 'fresh');

    await service.unstageFiles(['a.txt']);
    expect(status()).toBe('A  b.txt\nA  café.txt\n?? a.txt');
    await service.unstageAllFiles();
    expect(status()).toBe('?? a.txt\n?? b.txt\n?? café.txt');
    git('add', 'a.txt');
    await service.revertAllFiles();

    expect(fs.readdirSync(repo)).toEqual(['.git']);
  });
});
