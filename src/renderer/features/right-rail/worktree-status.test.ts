import { describe, expect, it } from 'vitest';
import type { FullGitStatus, GitChange } from '@shared/git';
import { separateConflicts } from './worktree-status';

const change = (
  path: string,
  status: GitChange['status'],
  additions: number,
  deletions = 0
): GitChange => ({ path, status, additions, deletions });

/**
 * devstation-eu3h.1: git reports an unmerged file in both the index and the
 * working tree column, so it reached CONFLICTS once from each list. The counts
 * are git's for a real conflict: none staged, the markers on disk.
 */
describe('separateConflicts', () => {
  const status: FullGitStatus = {
    staged: [change('clash.ts', 'conflicted', 0), change('ok.ts', 'modified', 2)],
    unstaged: [change('clash.ts', 'conflicted', 4), change('ok.ts', 'modified', 1, 1)],
    untracked: [],
    currentBranch: 'main',
    totalAdded: 2,
    totalDeleted: 0,
    uncommitted: { added: 7, removed: 1 },
  };

  it('lists a conflicted file once, with the lines its conflict adds on disk', () => {
    expect(separateConflicts(status).conflicts).toEqual([change('clash.ts', 'conflicted', 4)]);
  });

  it('leaves the other files where they are, a file in both lists included', () => {
    const { staged, unstaged } = separateConflicts(status);
    expect(staged).toEqual([change('ok.ts', 'modified', 2)]);
    expect(unstaged).toEqual([change('ok.ts', 'modified', 1, 1)]);
  });
});
