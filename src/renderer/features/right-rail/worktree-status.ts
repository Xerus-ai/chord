import type { FullGitStatus, GitChange } from '@shared/git';

export interface WorktreeStatus extends FullGitStatus {
  conflicts: GitChange[];
}

/**
 * The status with its conflicted files in a list of their own. Git gives every
 * conflict a code in both columns, so each is in the staged and the unstaged
 * list; the unstaged one is kept, since only it counts the conflict's lines.
 */
export function separateConflicts(status: FullGitStatus): WorktreeStatus {
  const isConflict = (change: GitChange) => change.status === 'conflicted';
  return {
    ...status,
    staged: status.staged.filter((change) => !isConflict(change)),
    unstaged: status.unstaged.filter((change) => !isConflict(change)),
    conflicts: status.unstaged.filter(isConflict),
  };
}
