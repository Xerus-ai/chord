import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { LocalFileSystem } from '@main/core/fs/impl/local-fs';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { GitService } from './git-service';

/**
 * A total whose lines could not be read is unknown, never a number that looks
 * certain (review of devstation-eu3h.1). A committed blob missing from the object
 * store is such a read: `git status` compares ids and still lists the file,
 * `git diff --cached --numstat` needs the contents and fails.
 */
describe('GitService.getFullStatus with staged lines git cannot read', () => {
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

  it('lists the file and has no total', async () => {
    fs.writeFileSync(path.join(repo, 'staged.txt'), 'one\ntwo\n');
    await git('add', 'staged.txt');
    const blob = await git('rev-parse', 'HEAD:staged.txt');
    fs.rmSync(path.join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    const ctx = new LocalExecutionContext({ root: repo });

    const status = await new GitService(ctx, ctx, new LocalFileSystem(repo)).getFullStatus();

    expect(status.staged.map((change) => change.path)).toEqual(['staged.txt']);
    expect(status.uncommitted).toBeNull();
  });
});
