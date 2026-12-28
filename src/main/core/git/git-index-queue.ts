import type { IExecutionContext } from '@main/core/execution-context/types';
import { comparablePath } from '@main/core/utils/comparable-path';
import { createKeyedQueue } from './keyed-queue';

/**
 * Git takes an exclusive `.git/index.lock` for the whole of any command that
 * writes the index. Chord runs several such commands against the same checkout
 * from independent triggers — a checkpoint revert, a commit, a per-file stage
 * or discard — so two of them overlapping makes the loser die with
 * "Unable to create '.../index.lock': File exists".
 *
 * Every index-mutating operation on a repo therefore goes through one promise
 * chain per repo path. Read-only git commands stay off the chain; so does the
 * network half of a push, which must not hold the lock for its whole duration.
 */
const queue = createKeyedQueue();

export function enqueueRepoIndexOp<T>(repoPath: string, run: () => Promise<T>): Promise<T> {
  // Two differently-cased spellings of one Windows path must share one queue,
  // or they never serialize and collide on index.lock after all.
  return queue(comparablePath(repoPath), run);
}

/** `enqueueRepoIndexOp` for the checkout `ctx` runs in. */
export function queueIndexOp<T>(ctx: IExecutionContext, run: () => Promise<T>): Promise<T> {
  if (!ctx.root) throw new Error('An index write needs the checkout it runs in');
  return enqueueRepoIndexOp(ctx.root, run);
}
