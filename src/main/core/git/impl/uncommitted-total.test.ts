import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { LocalFileSystem } from '@main/core/fs/impl/local-fs';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import {
  buildGitStateSnapshot,
  readGitStateInputs,
} from '@main/core/work-items/git-state-snapshot';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { GitService } from './git-service';

/**
 * devstation-eu3h.1: the owner's Changes total added the staged diff to the
 * unstaged one, so a line edited in both counted twice, while the teammate's
 * snapshot measures the same tree once, from HEAD to disk.
 */
describe('GitService.getFullStatus uncommitted total', () => {
  let repo: string;

  async function git(...args: string[]): Promise<void> {
    await new LocalExecutionContext({ root: repo }).exec(GIT_EXECUTABLE, args);
  }

  const write = (file: string, content: string) => fs.writeFileSync(path.join(repo, file), content);

  async function commitAll(message: string): Promise<void> {
    await git('add', '-A');
    await git('commit', '-q', '-m', message);
  }

  async function ownerStatus() {
    const ctx = new LocalExecutionContext({ root: repo });
    return new GitService(ctx, ctx, new LocalFileSystem(repo)).getFullStatus();
  }

  /** What the teammate's panel adds up: the files of the snapshot the owner's app uploads. */
  async function teammateTotal() {
    const { branch, porcelain, numstat } = await readGitStateInputs(repo);
    const { body } = await buildGitStateSnapshot(
      { workItemId: 'w', repoPath: repo },
      branch,
      porcelain,
      numstat,
      undefined
    );
    return {
      added: body.files.reduce((total, file) => total + file.additions, 0),
      removed: body.files.reduce((total, file) => total + file.deletions, 0),
    };
  }

  /** `clash.txt` in conflict, as a stash that no longer applies leaves it. */
  async function conflictOnClash(): Promise<void> {
    write('clash.txt', 'theirs\n');
    await git('stash', '-q');
    write('clash.txt', 'ours\n');
    await commitAll('ours');
    await expect(git('stash', 'pop')).rejects.toThrow();
  }

  beforeEach(async () => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-uncommitted-total-'));
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Chord Test');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
  });

  afterEach(() => {
    removeDirSync(repo);
  });

  async function commitBase(): Promise<void> {
    for (const file of ['line.txt', 'clash.txt', 'staged.txt', 'unstaged.txt'])
      write(file, 'one\n');
    await commitAll('base');
  }

  it('counts a line staged and edited again once, as the teammate’s total does', async () => {
    await commitBase();
    write('line.txt', 'staged\n');
    await git('add', 'line.txt');
    write('line.txt', 'edited again\n');

    const status = await ownerStatus();

    expect(status.staged.map((c) => c.path)).toEqual(['line.txt']);
    expect(status.unstaged.map((c) => c.path)).toEqual(['line.txt']);
    expect(status.uncommitted).toEqual({ added: 1, removed: 1 });
    expect(await teammateTotal()).toEqual({ added: 1, removed: 1 });
  });

  it('counts nothing for a staged edit undone on disk', async () => {
    await commitBase();
    write('line.txt', 'staged\n');
    await git('add', 'line.txt');
    write('line.txt', 'one\n');

    expect((await ownerStatus()).uncommitted).toEqual({ added: 0, removed: 0 });
    expect(await teammateTotal()).toEqual({ added: 0, removed: 0 });
  });

  it('equals the teammate’s total with a conflict and every other kind of change', async () => {
    await commitBase();
    await conflictOnClash();
    write('line.txt', 'staged\n');
    write('staged.txt', 'one\ntwo\n');
    await git('add', 'line.txt', 'staged.txt');
    write('line.txt', 'edited again\n');
    write('unstaged.txt', '');
    write('new.txt', 'a\nb\nc\n');

    // clash.txt +4 (three markers and "theirs"), line.txt +1 -1, staged.txt +1,
    // unstaged.txt -1, new.txt +3.
    expect((await ownerStatus()).uncommitted).toEqual({ added: 9, removed: 2 });
    expect(await teammateTotal()).toEqual({ added: 9, removed: 2 });
  });

  it('adds up the lists when no file is in both', async () => {
    await commitBase();
    write('staged.txt', 'one\ntwo\n');
    await git('add', 'staged.txt');
    write('unstaged.txt', '');
    write('new.txt', 'a\nb\nc\n');

    expect((await ownerStatus()).uncommitted).toEqual({ added: 4, removed: 1 });
    expect(await teammateTotal()).toEqual({ added: 4, removed: 1 });
  });

  it('keeps its total in a repository with no commit yet', async () => {
    write('first.txt', 'one\ntwo\n');
    await git('add', 'first.txt');
    write('first.txt', 'uno\ntwo\nthree\n');

    expect((await ownerStatus()).uncommitted).toEqual({ added: 3, removed: 0 });
  });
});
