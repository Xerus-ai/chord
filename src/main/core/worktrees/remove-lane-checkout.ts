import { existsSync, realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { withWorktreeLock } from '@main/core/git/worktree-lock';
import { comparablePath } from '@main/core/utils/comparable-path';
import { removeCompanionCheckout } from '@main/core/work-items/companion-checkout';
import {
  laneCompanion,
  removeWorkItemWorktree,
  type LaneCheckoutRow,
} from '@main/core/work-items/work-item-worktree-git';
import { db } from '@main/db/client';
import { repos } from '@main/db/schema-work-items';
import { log } from '@main/lib/logger';

function isMissingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** The folder itself, whichever link or spelling names it. */
function comparableRealPath(folder: string): string {
  return comparablePath(existsSync(folder) ? realpathSync.native(folder) : folder);
}

/**
 * A folder that belongs to the user, not to a lane: a registered repository
 * (which can itself be a linked worktree, so "is it linked" is no guard), or
 * any main checkout — `.git` is a directory there, a file in a linked one.
 */
export async function isRepoCheckout(folder: string): Promise<boolean> {
  const target = comparableRealPath(folder);
  const registered = db.select({ path: repos.path }).from(repos).all();
  if (registered.some((repo) => comparableRealPath(repo.path) === target)) return true;
  try {
    return (await stat(path.join(folder, '.git'))).isDirectory();
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
}

/**
 * Removes a lane's checkout, unless it is the user's own folder: one the user
 * adopted (plan §Phase 3 slice 6), which Chord never changes, or a
 * repository's own checkout (`isRepoCheckout`). Archive and Delete refuse the
 * latter before they change anything; the check here holds for every caller.
 * Neither can key on the folder being linked: both can be linked worktrees,
 * which `removeWorkItemWorktree` removes.
 *
 * A lane nested in a companion worktree takes that worktree along, after its
 * own checkout; the companion branch stays, as the lane's does. Throws when
 * the companion refuses (`removeCompanionCheckout`): callers check
 * `checkLaneRemovable` first, so that is something that changed meanwhile.
 */
export async function removeLaneCheckout(lane: LaneCheckoutRow): Promise<void> {
  if (lane.checkoutOrigin === 'adopted' || (await isRepoCheckout(lane.path))) {
    log.info("[worktrees] left the user's own checkout in place", {
      worktreeId: lane.id,
      path: lane.path,
      checkoutOrigin: lane.checkoutOrigin,
    });
    return;
  }
  await removeWorkItemWorktree(lane.path);
  const paired = laneCompanion(lane);
  if (!paired) return;
  const removed = await withWorktreeLock({ repoPaths: [paired.companion.path] }, () =>
    removeCompanionCheckout(paired)
  );
  if (!removed.success) throw new Error(removed.error.message);
  log.info('[worktrees] removed companion checkout', {
    worktreeId: lane.id,
    companionPath: paired.companionPath,
  });
}
