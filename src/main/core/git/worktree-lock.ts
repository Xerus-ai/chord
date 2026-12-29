import path from 'node:path';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { comparableRealPath } from '@main/core/utils/comparable-path';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { realPathOrNull } from '@main/core/utils/real-path';
import { createKeyedQueue } from './keyed-queue';

/**
 * Creating a lane reads what is free (a folder in the pool, a branch no
 * worktree has checked out) and then takes it, over several git commands.
 * Everything in the app that adds or removes worktrees of a repository
 * therefore takes turns, per repository and not per checkout: linked worktrees
 * share one list of worktrees and one set of branches.
 *
 * That includes `git worktree prune`: it can delete the record of a worktree
 * another git is just adding, in the moment before that git locks it.
 */
const queue = createKeyedQueue();

/** git's message in English (`LC_ALL=C`): its exit code, 128, covers every fatal error. */
function saysNoRepository(error: unknown): boolean {
  return /not a git repository/.test((error as { stderr?: string }).stderr ?? '');
}

/**
 * The repository's shared git folder, or the folder itself when it is missing or holds no
 * repository: `run` meets the same folder and reports it in its own terms. Any other failure
 * throws, because a key the repository's other checkouts do not share would lock nothing.
 */
async function repositoryKey(checkoutPath: string): Promise<string> {
  if (realPathOrNull(checkoutPath) === null) return comparableRealPath(checkoutPath);
  try {
    const { stdout } = await new LocalExecutionContext({ root: checkoutPath }).exec(
      GIT_EXECUTABLE,
      ['rev-parse', '--git-common-dir'],
      { env: { LC_ALL: 'C' } }
    );
    // Relative for a main checkout, absolute for a linked worktree.
    return comparableRealPath(path.resolve(checkoutPath, stdout.trim()));
  } catch (error) {
    if (saysNoRepository(error)) return comparableRealPath(checkoutPath);
    throw error;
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
  if (args.poolPath !== undefined) keys.push(comparableRealPath(args.poolPath));
  // Taken in one order everywhere, so two callers never each hold what the other waits for.
  const ordered = [...new Set(keys)].sort();
  return ordered.reduceRight<() => Promise<T>>((inner, key) => () => queue(key, inner), run)();
}
