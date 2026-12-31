import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { readWorktreeBranchState, readWorktreeChangeSummary } from './worktree-change-summary';

function git(cwd: string, ...args: string[]): string {
  return execFileSync(GIT_EXECUTABLE, args, { cwd, encoding: 'utf8' }).trim();
}

function commitFile(repo: string, file: string, lines: number, message: string): void {
  const body = Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n');
  fs.writeFileSync(path.join(repo, file), `${body}\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

function configure(repo: string): void {
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Chord Test');
  git(repo, 'config', 'commit.gpgsign', 'false');
}

/**
 * A lane whose checkout folder was deleted outside Chord, or that git refuses,
 * is a typed state of that lane alone — `unreadable`, with the reason the
 * sidebar shows on hover — while every other lane is counted as usual.
 */
describe('readWorktreeChangeSummary', () => {
  let root: string;
  let clone: string;
  let kept: string;
  let deleted: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-change-summary-'));
    const upstream = path.join(root, 'upstream');
    clone = path.join(root, 'clone');
    kept = path.join(root, 'kept');
    deleted = path.join(root, 'deleted');
    fs.mkdirSync(upstream);
    git(upstream, 'init', '-q', '-b', 'main');
    configure(upstream);
    commitFile(upstream, 'base.txt', 1, 'base');
    git(root, 'clone', '-q', upstream, clone);
    configure(clone);

    git(clone, 'worktree', 'add', '-q', '--no-track', '-b', 'chord/kept', kept, 'origin/main');
    commitFile(kept, 'kept.txt', 3, 'kept work');
    git(
      clone,
      'worktree',
      'add',
      '-q',
      '--no-track',
      '-b',
      'chord/deleted',
      deleted,
      'origin/main'
    );
    commitFile(deleted, 'deleted.txt', 4, 'deleted work');
    removeDirSync(deleted);
  });

  afterEach(() => {
    removeDirSync(root);
  });

  it('reports a lane whose checkout folder was deleted as unreadable, with no +/−', async () => {
    const branch = await readWorktreeBranchState(deleted);
    expect(branch.kind).toBe('unreadable');
    if (branch.kind !== 'unreadable') return;
    expect(branch.message).toContain(deleted);
    expect(branch.message).toContain('missing');

    const summary = await readWorktreeChangeSummary(
      { path: deleted, branchName: 'chord/deleted', targetRef: 'origin/main' },
      branch,
      'repoDefault'
    );

    expect(summary).toEqual({ compareBase: branch, diffStats: null });
  });

  it('still counts the other lane against its target', async () => {
    const branch = await readWorktreeBranchState(kept);

    const summary = await readWorktreeChangeSummary(
      { path: kept, branchName: 'chord/kept', targetRef: 'origin/main' },
      branch,
      'repoDefault'
    );

    expect(summary).toEqual({
      compareBase: { kind: 'ref', mode: 'repoDefault', ref: 'origin/main' },
      diffStats: { added: 3, removed: 0 },
    });
  });

  describe('a folder git refuses', () => {
    const NOT_A_REPOSITORY =
      'the folder is not in a Git repository. If its repository was moved or renamed, put it back where it was.';
    let notARepo: string;
    let logged: string[];

    beforeEach(() => {
      notARepo = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-not-a-repo-'));
      logged = [];
      vi.spyOn(console, 'warn').mockImplementation((...input: unknown[]) => {
        logged.push(JSON.stringify(input));
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      removeDirSync(notARepo);
    });

    it('is unreadable with a plain reason, and git’s own text is in the log', async () => {
      const branch = await readWorktreeBranchState(notARepo);

      expect(branch).toEqual({
        kind: 'unreadable',
        message: `Git could not read ${notARepo}: ${NOT_A_REPOSITORY}`,
      });
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain('fatal: not a git repository');
      expect(logged[0]).toContain(JSON.stringify(notARepo));
    });

    it('gives a compare base git cannot read the same plain reason, and logs git’s text', async () => {
      const summary = await readWorktreeChangeSummary(
        { path: notARepo, branchName: 'chord/kept', targetRef: 'origin/main' },
        { kind: 'readable', info: { currentBranch: 'chord/kept', defaultBranch: 'main' } },
        'upstream'
      );

      expect(summary).toEqual({
        compareBase: {
          kind: 'unreadable',
          message: `Could not read the compare base of chord/kept: ${NOT_A_REPOSITORY}`,
        },
        diffStats: null,
      });
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain('fatal: not a git repository');
      expect(logged[0]).toContain(JSON.stringify(notARepo));
    });

    it('names the branch of a lane whose branch was deleted or renamed', async () => {
      const branch = await readWorktreeBranchState(kept);

      const summary = await readWorktreeChangeSummary(
        { path: kept, branchName: 'chord/renamed-away', targetRef: 'origin/main' },
        branch,
        'upstream'
      );

      expect(summary.compareBase).toEqual({
        kind: 'unreadable',
        message:
          'Could not read the compare base of chord/renamed-away: the branch chord/renamed-away no longer exists. It was renamed or deleted outside Chord; create it again to compare against its upstream.',
      });
    });
  });
});
