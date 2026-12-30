import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import type { IExecutionContext } from '@main/core/execution-context/types';
import { LocalFileSystem } from '@main/core/fs/impl/local-fs';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { GitService } from './git-service';

/** This machine's git as a checkout on another host is read: files through the file system, not from disk. */
function asRemote(local: LocalExecutionContext): IExecutionContext {
  return {
    root: local.root,
    supportsLocalSpawn: false,
    exec: (...args) => local.exec(...args),
    execStreaming: (...args) => local.execStreaming(...args),
    dispose: () => local.dispose(),
  };
}

/**
 * A total whose lines could not be read is unknown, never a number that looks
 * certain (review of devstation-eu3h.1). A committed blob missing from the object
 * store is such a read: `git status` compares ids and still lists the file,
 * `git diff --cached --numstat` needs the contents and fails.
 */
describe('GitService.getFullStatus with lines it cannot read', () => {
  let repo: string;

  async function git(...args: string[]): Promise<string> {
    const { stdout } = await new LocalExecutionContext({ root: repo }).exec(GIT_EXECUTABLE, args);
    return stdout.trim();
  }

  beforeEach(async () => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-uncommitted-unread-'));
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Chord Test');
    await git('config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repo, 'staged.txt'), 'one\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'base');
  });

  afterEach(() => {
    removeDirSync(repo);
  });

  const readStatus = (ctx: IExecutionContext) =>
    new GitService(ctx, ctx, new LocalFileSystem(repo)).getFullStatus();

  async function removeCommittedBlob(): Promise<void> {
    const blob = await git('rev-parse', 'HEAD:staged.txt');
    fs.rmSync(path.join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  }

  it('lists the file and has no total when the staged lines fail', async () => {
    fs.writeFileSync(path.join(repo, 'staged.txt'), 'one\ntwo\n');
    await git('add', 'staged.txt');
    await removeCommittedBlob();

    const status = await readStatus(new LocalExecutionContext({ root: repo }));

    expect(status.staged.map((change) => change.path)).toEqual(['staged.txt']);
    expect(status.uncommitted).toBeNull();
  });

  it('lists the file and has no total when the unstaged lines fail', async () => {
    fs.writeFileSync(path.join(repo, 'staged.txt'), 'one\ntwo\n');
    await removeCommittedBlob();

    const status = await readStatus(new LocalExecutionContext({ root: repo }));

    expect(status.unstaged.map((change) => change.path)).toEqual(['staged.txt']);
    expect(status.uncommitted).toBeNull();
  });

  it('has no total for a new file on another host too large to read whole', async () => {
    fs.writeFileSync(path.join(repo, 'large.log'), 'line\n'.repeat(300_000));

    const status = await readStatus(asRemote(new LocalExecutionContext({ root: repo })));

    expect(status.untracked.map((change) => change.path)).toEqual(['large.log']);
    expect(status.uncommitted).toBeNull();
  });

  it('counts a new link to a folder on another host as the one line git keeps', async () => {
    fs.mkdirSync(path.join(repo, 'folder'));
    fs.symlinkSync(path.join(repo, 'folder'), path.join(repo, 'linked'), 'junction');

    const status = await readStatus(asRemote(new LocalExecutionContext({ root: repo })));

    expect(status.uncommitted).toEqual({ added: 1, removed: 0 });
  });

  it('counts a new repository inside the checkout as the one line git keeps', async () => {
    await git('init', '--quiet', 'nested');
    fs.writeFileSync(path.join(repo, 'nested', 'own.txt'), 'own\nlines\n');

    const status = await readStatus(new LocalExecutionContext({ root: repo }));

    expect(status.untracked.map((change) => change.path)).toEqual(['nested/']);
    expect(status.uncommitted).toEqual({ added: 1, removed: 0 });
  });

  it('keeps its total when a new file is gone before it is read', async () => {
    fs.writeFileSync(path.join(repo, 'staged.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, 'temporary.txt'), 'gone\n');
    const local = new LocalExecutionContext({ root: repo });

    const status = await readStatus({
      ...asRemote(local),
      supportsLocalSpawn: true,
      execStreaming: async (...args) => {
        await local.execStreaming(...args);
        fs.rmSync(path.join(repo, 'temporary.txt'));
      },
    });

    expect(status.uncommitted).toEqual({ added: 1, removed: 0 });
  });
});
