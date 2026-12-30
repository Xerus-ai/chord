import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { buildGitStateSnapshot, readGitStateInputs } from './git-state-snapshot';

/**
 * A conflict is unresolved until its file is added, whatever is on disk. One
 * whose file reads as HEAD has it has no line to count, but it still blocks
 * the merge: without it the teammate read "Up to date, no changes" while the
 * owner's panel said CONFLICTS 1 (review of devstation-eu3h.1).
 */
describe('buildGitStateSnapshot over a conflict with no difference from HEAD', () => {
  let repo: string;

  const git = (...args: string[]) =>
    execFileSync(GIT_EXECUTABLE, args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  const write = (content: string) => fs.writeFileSync(path.join(repo, 'clash.txt'), content);

  /** Commits what `change` does to clash.txt on each side, then merges theirs into ours. */
  function conflict(ours: () => void, theirs: () => void): void {
    git('switch', '-q', '-c', 'theirs');
    theirs();
    git('commit', '-q', '-a', '-m', 'theirs');
    git('switch', '-q', 'main');
    ours();
    git('commit', '-q', '-a', '-m', 'ours');
    expect(() => git('merge', '-q', 'theirs')).toThrow();
  }

  async function captureFiles() {
    const { branch, porcelain, numstat } = await readGitStateInputs(repo);
    const { body } = await buildGitStateSnapshot(
      { workItemId: 'w', repoPath: repo },
      branch,
      porcelain,
      numstat,
      undefined
    );
    return body.files.map(({ path: file, status, additions, deletions }) => ({
      file,
      status,
      additions,
      deletions,
    }));
  }

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-gitstate-unmerged-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Chord Test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.autocrlf', 'false');
    git('config', 'merge.conflictStyle', 'merge');
    write('base\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
  });

  afterEach(() => {
    removeDirSync(repo);
  });

  const listedWithoutLines = [
    { file: 'clash.txt', status: 'modified', additions: 0, deletions: 0 },
  ];

  it('lists a file we changed and they deleted', async () => {
    conflict(
      () => write('ours\n'),
      () => fs.rmSync(path.join(repo, 'clash.txt'))
    );
    expect(git('status', '--porcelain')).toBe('UD clash.txt\n');

    expect(await captureFiles()).toEqual(listedWithoutLines);
  });

  it('lists a conflict put back to our side but not added', async () => {
    conflict(
      () => write('ours\n'),
      () => write('theirs\n')
    );
    write('ours\n');
    expect(git('status', '--porcelain')).toBe('UU clash.txt\n');

    expect(await captureFiles()).toEqual(listedWithoutLines);
  });

  it('lists a file we deleted and they changed, removed from disk again', async () => {
    conflict(
      () => fs.rmSync(path.join(repo, 'clash.txt')),
      () => write('theirs\n')
    );
    fs.rmSync(path.join(repo, 'clash.txt'));
    expect(git('status', '--porcelain')).toBe('DU clash.txt\n');

    expect(await captureFiles()).toEqual(listedWithoutLines);
  });

  it('lists a conflict with its markers on disk once', async () => {
    conflict(
      () => write('ours\n'),
      () => write('theirs\n')
    );

    expect(await captureFiles()).toEqual([
      { file: 'clash.txt', status: 'modified', additions: 4, deletions: 0 },
    ]);
  });
});
