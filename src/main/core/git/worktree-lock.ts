import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { comparablePath } from '@main/core/utils/comparable-path';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { createKeyedQueue } from './keyed-queue';

/**
 * Creating a lane reads what is free (a folder in the pool, a branch no
 * worktree has checked out) and then takes it, over several git commands.
 * Everything in the app that adds or removes worktrees of a repository
 * therefore takes turns, per repository and not per checkout: linked worktrees
 * share one list of worktrees and one set of branches.
 *
 * A single `git worktree prune` needs no turn: git locks a worktree it is
 * still adding against it.
 */
const queue = createKeyedQueue();

function folderKey(folder: string): string {
  return comparablePath(existsSync(folder) ? realpathSync.native(folder) : folder);
}

/** The repository's shared git folder, or the folder itself when git finds no repository there. */
async function repositoryKey(checkoutPath: string): Promise<string> {
  try {
    const { stdout } = await new LocalExecutionContext({ root: checkoutPath }).exec(
      GIT_EXECUTABLE,
      ['rev-parse', '--git-common-dir']
    );
    // Relative for a main checkout, absolute for a linked worktree.
    return folderKey(path.resolve(checkoutPath, stdout.trim()));
  } catch {
    // Missing, or not a repository: `run` meets the same folder and reports it in its own terms.
    return folderKey(checkoutPath);
  }
}

/**
 * Runs `run` while nothing else adds or removes worktrees of these
 * repositories, or places a lane in this pool (two clones can share one).
 * Not reentrant: `run` must not take the lock again, or it waits for itself.
 */
export async function withWorktreeLock<T>(
  args: {
    /** Any checkout of each repository. */
    repoPaths: readonly string[];
    /** The folder the lanes' checkouts go in. */
    poolPath?: string;
  },
  run: () => Promise<T>
): Promise<T> {
  const keys = await Promise.all(args.repoPaths.map(repositoryKey));
  if (args.poolPath !== undefined) keys.push(folderKey(args.poolPath));
  // Taken in one order everywhere, so two callers never each hold what the other waits for.
  const ordered = [...new Set(keys)].sort();
  return ordered.reduceRight<() => Promise<T>>((inner, key) => () => queue(key, inner), run)();
}
