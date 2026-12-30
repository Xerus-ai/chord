import type { GitChange, LineTotal } from '@shared/git';
import type { IExecutionContext } from '@main/core/execution-context/types';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { log } from '@main/lib/logger';
import { parseNumstat } from '../numstat';
import { EMPTY_TREE, WORKING_TREE_DIFF } from '../working-tree-diff';

interface ChangeLists {
  staged: GitChange[];
  unstaged: GitChange[];
  untracked: GitChange[];
}

function sumLines(changes: Iterable<{ additions: number; deletions: number }>): LineTotal {
  const total: LineTotal = { added: 0, removed: 0 };
  for (const { additions, deletions } of changes) {
    total.added += additions;
    total.removed += deletions;
  }
  return total;
}

async function hasCommit(ctx: IExecutionContext): Promise<boolean> {
  try {
    await ctx.exec(GIT_EXECUTABLE, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}

/**
 * The lines a checkout changes against its last commit, new files included:
 * the measure of a teammate's snapshot (`git-state-snapshot.ts`). A file both
 * staged and edited again may have changed the same line twice, and its two
 * counts do not say so: only git can compare HEAD with the disk
 * (devstation-eu3h.1). Without such a file the lists add up to the same
 * number, and this polled read starts no further process. Null: unreadable.
 */
export async function readUncommittedTotal(
  ctx: IExecutionContext,
  { staged, unstaged, untracked }: ChangeLists
): Promise<LineTotal | null> {
  const stagedPaths = new Set(staged.map((change) => change.path));
  if (!unstaged.some((change) => stagedPaths.has(change.path))) {
    return sumLines([...staged, ...unstaged, ...untracked]);
  }
  try {
    const base = (await hasCommit(ctx)) ? 'HEAD' : EMPTY_TREE;
    const { stdout } = await ctx.exec(GIT_EXECUTABLE, [
      ...WORKING_TREE_DIFF,
      '--numstat',
      '--no-renames',
      base,
    ]);
    return sumLines([...parseNumstat(stdout).values(), ...untracked]);
  } catch (error) {
    log.warn('[git] could not count the uncommitted lines', { error: String(error) });
    return null;
  }
}
