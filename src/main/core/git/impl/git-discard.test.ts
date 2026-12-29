import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import type { IExecutionContext } from '@main/core/execution-context/types';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { discardWorkItemFileChanges, revertWorkItemFile } from '@main/core/work-items/file-revert';
import { readChangedFiles } from '@main/core/work-items/work-item-git-reads';
import { commit } from './git-remote-ops';
import type { GitService } from './git-service';
import { revertFiles } from './git-status-ops';
import { createScratchCheckout } from './scratch-checkout';

/** What a discard removes and what it must leave, on real repositories. */
describe('discarding changes', () => {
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

  it('discards a non-ASCII file back to HEAD, and a staged new file altogether', async () => {
    fs.writeFileSync(file('café.txt'), 'edited\n');
    fs.writeFileSync(file('new.txt'), 'new\n');
    git('add', 'new.txt');

    await service.revertFiles(['café.txt', 'new.txt']);

    expect(lines('café.txt')).toBe('base');
    expect(fs.existsSync(file('new.txt'))).toBe(false);
    expect(status()).toBe('');
  });

  it('refuses a new file beyond a link and discards nothing else in the list', async () => {
    const outside = fs.mkdtempSync(path.join(root, 'outside-'));
    fs.writeFileSync(path.join(outside, 'kept.txt'), 'outside');
    fs.symlinkSync(outside, file('docs'), 'junction');
    fs.writeFileSync(file('café.txt'), 'edited\n');

    await expect(service.revertFiles(['café.txt', 'docs/kept.txt'])).rejects.toThrow(/outside/);

    expect(fs.readFileSync(path.join(outside, 'kept.txt'), 'utf8')).toBe('outside');
    expect(lines('café.txt')).toBe('edited');
  });

  it.skipIf(process.platform === 'win32')(
    'discards the new file named, not one its name resembles',
    async () => {
      fs.mkdirSync(file('dir'));
      fs.writeFileSync(file('dir/kept.txt'), 'base\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'dir');
      fs.writeFileSync(file('dir/kept.txt'), 'edited\n');
      fs.writeFileSync(file('staged.txt'), 'staged\n');
      git('add', 'staged.txt');
      fs.writeFileSync(file('dir\\kept.txt'), 'new\n');
      fs.writeFileSync(file('*.txt'), 'new\n');

      await discardWorkItemFileChanges(repo, 'dir\\kept.txt');
      await discardWorkItemFileChanges(repo, '*.txt');

      expect(lines('dir/kept.txt')).toBe('edited');
      expect(status()).toBe(' M dir/kept.txt\nA  staged.txt');
    }
  );

  it('discards a new link and leaves what it points to', async () => {
    const target = path.join(root, 'elsewhere');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'kept.txt'), 'kept\n');
    fs.symlinkSync(target, file('folder-link'), 'dir');
    fs.symlinkSync(path.join(root, 'nowhere'), file('dangling-link'), 'file');

    await service.revertFiles(['folder-link', 'dangling-link']);

    expect(status()).toBe('');
    expect(fs.readdirSync(target)).toEqual(['kept.txt']);
  });

  it('keeps the file when git cannot read what HEAD has', async () => {
    fs.writeFileSync(file('a.txt'), 'edited\n');
    const orphan = [
      `tree ${'1'.repeat(40)}`,
      'author t <t@example.com> 1700000000 +0000',
      'committer t <t@example.com> 1700000000 +0000',
      '',
      'its tree is missing',
      '',
    ].join('\n');
    const sha = execFileSync(GIT_EXECUTABLE, ['hash-object', '-t', 'commit', '-w', '--stdin'], {
      cwd: repo,
      encoding: 'utf8',
      input: orphan,
    }).trim();
    git('update-ref', 'refs/heads/main', sha);

    await expect(discardWorkItemFileChanges(repo, 'a.txt')).rejects.toThrow('not a tree object');

    expect(lines('a.txt')).toBe('edited');
  });

  it('discards a new file in a repository without commits', async () => {
    git('checkout', '-q', '--orphan', 'fresh');

    await service.revertFiles(['a.txt']);

    expect(fs.existsSync(file('a.txt'))).toBe(false);
    expect(status()).toBe('A  b.txt\nA  café.txt');
  });

  it('stops a discard whose hook never ends, and lets the next write through', async () => {
    fs.writeFileSync(file('.git/hooks/post-checkout'), '#!/bin/sh\nexec sleep 30\n', {
      mode: 0o755,
    });
    fs.writeFileSync(file('a.txt'), 'edited\n');
    fs.writeFileSync(file('new.txt'), 'new\n');
    const ctx = new LocalExecutionContext({ root: repo });

    const discarding = revertFiles(ctx, ['a.txt'], 500);
    const staged = service.stageFiles(['new.txt']);

    await expect(discarding).rejects.toMatchObject({ killed: true });
    await staged;
    expect(status()).toBe('A  new.txt');
  });

  /** Runs commands here under the rules of an SSH host: no local paths, and only the signal stops one. */
  function hostWithoutLocalFiles(): IExecutionContext {
    const local = new LocalExecutionContext({ root: repo });
    return {
      root: repo,
      supportsLocalSpawn: false,
      exec: (command, args, opts) => local.exec(command, args, { ...opts, timeout: undefined }),
      execStreaming: (...args) => local.execStreaming(...args),
      dispose: () => local.dispose(),
    };
  }

  it('stops a commit by its signal where no child can be timed out', async () => {
    const remote = hostWithoutLocalFiles();
    fs.writeFileSync(file('.git/hooks/pre-commit'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    fs.writeFileSync(file('a.txt'), 'edited\n');
    git('add', 'a.txt');

    expect(await commit(remote, 'never', 500)).toMatchObject({
      success: false,
      error: { type: 'error', message: expect.stringContaining('took longer than') },
    });
  }, 15_000);

  it.skipIf(process.platform === 'win32')(
    'discards exactly the new entry named on a host without local files',
    async () => {
      fs.mkdirSync(file('dir'));
      fs.writeFileSync(file('dir/kept.txt'), 'kept\n');
      fs.writeFileSync(file('dir\\kept.txt'), 'new\n');
      fs.symlinkSync(path.join(root, 'nowhere'), file('dangling-link'), 'file');
      fs.symlinkSync(file('dir'), file('folder-link'), 'dir');

      await revertFiles(hostWithoutLocalFiles(), ['dir\\kept.txt', 'dangling-link', 'folder-link']);

      expect(status()).toBe('?? dir/');
      expect(lines('dir/kept.txt')).toBe('kept');
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a new file beyond a link on a host without local files, and discards nothing else',
    async () => {
      const outside = path.join(root, 'outside');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'kept.txt'), 'outside\n');
      fs.symlinkSync(outside, file('docs'), 'dir');
      fs.writeFileSync(file('new.txt'), 'new\n');

      await expect(
        revertFiles(hostWithoutLocalFiles(), ['new.txt', 'docs/kept.txt'])
      ).rejects.toThrow(/outside the repo/);

      expect(fs.readFileSync(path.join(outside, 'kept.txt'), 'utf8')).toBe('outside\n');
      expect(lines('new.txt')).toBe('new');
    }
  );

  it('keeps the file when the branch no longer names a commit git can read', async () => {
    fs.writeFileSync(file('a.txt'), 'edited\n');
    // What a power loss can leave of a ref git was writing.
    fs.writeFileSync(file('.git/refs/heads/main'), '');

    await expect(discardWorkItemFileChanges(repo, 'a.txt')).rejects.toThrow('HEAD');

    expect(lines('a.txt')).toBe('edited');
  });

  it('refuses to discard a file outside the checkout', async () => {
    fs.writeFileSync(file('top.txt'), 'mine\n');
    fs.mkdirSync(file('sub'));
    const inSub = new LocalExecutionContext({ root: file('sub') });

    await expect(revertFiles(inSub, ['../top.txt'])).rejects.toThrow('outside');

    expect(lines('top.txt')).toBe('mine');
  });

  it('keeps new files when discarding everything cannot reset the tracked ones', async () => {
    fs.writeFileSync(file('a.txt'), 'edited\n');
    fs.writeFileSync(file('new.txt'), 'new\n');
    // Held by git in the user's own terminal, which takes no turn in Chord's queue.
    fs.writeFileSync(file('.git/index.lock'), '');

    await expect(service.revertAllFiles()).rejects.toThrow('index.lock');

    expect(lines('new.txt')).toBe('new');
    expect(lines('a.txt')).toBe('edited');
  });

  it('shows a staged rename as the Changes tab does, and discards both halves', async () => {
    git('mv', 'b.txt', 'renamed.txt');

    const { staged } = await service.getFullStatus();
    const tab = await readChangedFiles(repo);

    const rows = staged.map(({ path: name, additions, deletions }) => [name, additions, deletions]);
    expect(rows.sort()).toEqual([
      ['b.txt', 0, 2],
      ['renamed.txt', 2, 0],
    ]);
    expect(rows).toEqual(tab.map((change) => [change.name, change.added, change.removed]).sort());

    await service.revertFiles(staged.map((change) => change.path));
    expect(status()).toBe('');
    expect(lines('b.txt')).toBe('base\nsecond');
  });

  it('keeps work the rail is staging when the row it was offered on is reverted', async () => {
    fs.writeFileSync(file('a.txt'), 'edited\n');

    const staging = service.stageFiles(['a.txt']);
    await expect(revertWorkItemFile(repo, 'a.txt')).rejects.toThrow('staged changes');
    await staging;

    expect(status()).toBe('M  a.txt');
  });

  it('leaves the pathspecs of a hook to the hook', async () => {
    fs.writeFileSync(
      file('.git/hooks/post-checkout'),
      '#!/bin/sh\ngit ls-files "*.txt" > .git/seen\n',
      { mode: 0o755 }
    );
    fs.writeFileSync(file('a.txt'), 'edited\n');

    await service.revertFiles(['a.txt']);

    expect(lines('.git/seen').split('\n')).toHaveLength(3);
  });
});
