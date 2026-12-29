import { cancelLaneWaiters } from '@main/core/worktrees/lane-readiness';
import { isRegisteredRepo, removeLaneCheckout } from '@main/core/worktrees/remove-lane-checkout';
import { releaseWorktreeWorkspace } from '@main/core/worktrees/workspace-bridge';
import type { WorkItemWorktreeRow } from '@main/db/schema-work-items';
import { log } from '@main/lib/logger';
import { stopWorkItemSessions } from './stop-checkout-sessions';

/**
 * Stops what runs in a deleted work item's lanes and removes their checkouts.
 *
 * Runs after the checkpoint refs are released, never before: the refs live in
 * the worktree's repo and releasing them needs the checkout still present.
 *
 * A failure here must not block the deletion the user asked for: the row is
 * already past the point of no return, and a leftover worktree directory is
 * recoverable with `git worktree prune`. Work items created before worktrees
 * shipped hold the repo root here, which `removeLaneCheckout` leaves in place.
 *
 * Every worktree row is released, including already-archived ones — their
 * checkout is already gone, so `removeWorkItemWorktree` no-ops for them — and
 * the primary is released last so a mid-loop failure leaves the work item's
 * own `repoPath` checkout intact as long as possible. An adopted checkout is
 * the user's and stays (`removeLaneCheckout`); its rows and checkpoint refs go
 * like any other.
 */
export async function removeWorkItemCheckouts(
  workItemId: string,
  lanes: readonly WorkItemWorktreeRow[]
): Promise<void> {
  // Its sessions first: a terminal still open in a checkout keeps it from
  // being removed on Windows, and the folder would outlive the item.
  await stopWorkItemSessions(workItemId);

  const nonPrimaryFirst = [...lanes].sort((a, b) => a.isPrimary - b.isPrimary);
  for (const lane of nonPrimaryFirst) {
    // A lane whose checkout was never created still holds the repository's
    // path (see createWorkItem). That folder is the user's, and it can itself
    // be a linked worktree — so no registered repository is ever removed here.
    if (isRegisteredRepo(lane.path)) continue;
    try {
      // Before removing the checkout: on Windows, `git worktree remove`
      // fails while a lifecycle terminal or any other process still has
      // its cwd inside the checkout, which is exactly what an acquired
      // workspace holds open.
      cancelLaneWaiters(lane.id, 'work item deleted');
      await releaseWorktreeWorkspace(lane.id);
      await removeLaneCheckout(lane);
    } catch (error) {
      log.warn('[work-items] could not remove worktree; deleting the work item anyway', {
        workItemId,
        worktreeId: lane.id,
        path: lane.path,
        error: String(error),
      });
    }
  }
}
