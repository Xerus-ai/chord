import { existsSync } from 'node:fs';
import { LaneBranchMissingError } from './lane-compare-base';

function readErrorField(error: unknown, field: 'code' | 'stderr'): unknown {
  return typeof error === 'object' && error !== null
    ? (error as Record<string, unknown>)[field]
    : undefined;
}

/**
 * Why a checkout could not be read, and what to do about it, for the sidebar's
 * tooltip. It is written to follow a colon, and never repeats git's own text:
 * the caller logs that.
 *
 * Reads the error's code and git's stderr, not its message, which starts with
 * the command line and so holds the user's own folder and branch names. A git
 * set to another language matches none of the texts and gets the last reason.
 */
export function describeUnreadableCause(worktreePath: string, error: unknown): string {
  if (error instanceof LaneBranchMissingError) {
    return `the branch ${error.branch} no longer exists. It was renamed or deleted outside Chord; create it again to compare against its upstream.`;
  }
  // Before the code: node reports a missing working folder as a missing program (ENOENT).
  if (!existsSync(worktreePath)) return 'the checkout folder is missing.';

  const code = readErrorField(error, 'code');
  if (code === 'ENOENT') {
    return 'Git was not found on this computer. Install Git, then restart Chord.';
  }

  const stderr = String(readErrorField(error, 'stderr') ?? '');
  // Before permission: git also warns "Permission denied" about a config file it can do without.
  if (stderr.includes('not a git repository')) {
    return 'the folder is not in a Git repository. If its repository was moved or renamed, put it back where it was.';
  }
  if (stderr.includes(".lock': File exists")) {
    return 'another Git process is using the repository. Wait for it to finish; if none is running, delete the leftover .lock file in its .git folder.';
  }
  if (
    code === 'EACCES' ||
    code === 'EPERM' ||
    stderr.includes('Permission denied') ||
    stderr.includes('dubious ownership')
  ) {
    return 'your user account is not allowed to read it. Check who owns the folder and its permissions.';
  }
  return 'Git failed for a reason Chord does not recognize. Run "git status" in the folder to see what Git reports.';
}
