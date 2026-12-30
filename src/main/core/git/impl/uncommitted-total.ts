import type { GitChange, LineTotal } from '@shared/git';
import type { IExecutionContext } from '@main/core/execution-context/types';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { log } from '@main/lib/logger';
import { parseNumstat, type NumstatCounts } from '../numstat';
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

/** The lines `git diff <range>` changes, by path. Null, logged, when git could not read them. */
export async function readNumstat(
  ctx: IExecutionContext,
  range: string[]
): Promise<Map<string, NumstatCounts> | null> {
  try {
    const { stdout } = await ctx.exec(GIT_EXECUTABLE, [
      ...WORKING_TREE_DIFF,
      '--numstat',
      '--no-renames',
      ...range,
    ]);
    return parseNumstat(stdout);
  } catch (error) {
    log.warn('[git] could not count the changed lines', { range, error: String(error) });
    return null;
  }
}

/** What a checkout's files are compared with. Null, logged, when git could not say. */
async function readLastCommit(ctx: IExecutionContext): Promise<string | null> {
  try {
    await ctx.exec(GIT_EXECUTABLE, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return 'HEAD';
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return EMPTY_TREE;
    log.warn('[git] could not read the last commit', { error: String(error) });
    return null;
  }
}

/**
 * The lines a checkout changes against its last commit, new files included:
 * the measure of a teammate's snapshot (`git-state-snapshot.ts`). A file both
 * staged and edited again may have changed the same line twice, and its two
 * counts do not say so: only git can compare HEAD with the disk
 * (devstation-eu3h.1). Without such a file the lists add up, and this polled
 * read starts no further process; a file removed from the index but kept on
 * disk still counts as deleted and added. Null: unreadable.
 */
export async function readUncommittedTotal(
  ctx: IExecutionContext,
  { staged, unstaged, untracked }: ChangeLists
): Promise<LineTotal | null> {
  const stagedPaths = new Set(staged.map((change) => change.path));
  if (!unstaged.some((change) => stagedPaths.has(change.path))) {
    return sumLines([...staged, ...unstaged, ...untracked]);
  }
  const lastCommit = await readLastCommit(ctx);
  const tracked = lastCommit && (await readNumstat(ctx, [lastCommit]));
  return tracked ? sumLines([...tracked.values(), ...untracked]) : null;
}
