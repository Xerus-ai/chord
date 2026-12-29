import { existsSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { err, ok, type Result } from '@shared/result';
import type { Worktree } from '@shared/worktrees';
import { restoreCheckpointCommit } from '@main/core/checkpoints/checkpoint-git';
import { withWorktreeLock } from '@main/core/git/worktree-lock';
import { rethrowAfterRollback } from '@main/core/work-items/rethrow-after-rollback';
import {
  restoreLaneCompanion,
  type LaneCompanionRestoreError,
} from '@main/core/work-items/work-item-worktree-git';
import { askScriptApproval } from '@main/core/workspaces/ask-script-approval';
import { db } from '@main/db/client';
import { workItemWorktrees, type WorkItemWorktreeRow } from '@main/db/schema-work-items';
import { log } from '@main/lib/logger';
import {
  branchExists,
  readArchiveSnapshot,
  releaseArchiveRefs,
  restoreLaneCheckout,
  type RestoreCheckoutError,
} from './lane-archive-git';
import { runLaneSetup } from './lane-setup';
import { toWorktreeDto } from './service';
import { acquireWorktreeWorkspace } from './workspace-bridge';
import { scheduleWorktreeCloudSync } from './worktree-cloud-sync';
import { findWorktreeRow, getPrimaryWorktreeRow } from './worktree-lookup';

export type RestoreWorktreeError =
  | { type: 'not_found' }
  | { type: 'not_archived' }
  | { type: 'branch_missing' }
  | { type: 'checkout_missing'; path: string }
  | { type: 'branch_checked_out'; path: string }
  | LaneCompanionRestoreError;

async function reopenLane(row: WorkItemWorktreeRow, runSetup: boolean): Promise<Worktree> {
  // The workspace first: the moment the lane reads as live, the rail reads its
  // git state through it (devstation-b3d4). As at create, a lane with no
  // workspace backend yet is still usable, and boot acquisition retries it.
  try {
    await acquireWorktreeWorkspace(row);
  } catch (error) {
    log.warn('[worktrees] could not acquire workspace for restored lane', {
      worktreeId: row.id,
      error: String(error),
    });
  }
  await db
    .update(workItemWorktrees)
    .set({ archivedAt: null, ...(runSetup ? { setupStatus: 'pending' } : {}) })
    .where(eq(workItemWorktrees.id, row.id));
  const updated = findWorktreeRow(row.id);
  if (!updated) throw new Error(`Restored worktree ${row.id} but could not read it back`);
  // Records its own outcome (setup_status + log) and never rejects.
  if (runSetup) void runLaneSetup(row.id, askScriptApproval);
  scheduleWorktreeCloudSync(row.workItemId);
  return toWorktreeDto(updated);
}

/** The lane's companion half, then its own checkout, back at their paths; or neither. */
async function checkOutAgain(
  row: WorkItemWorktreeRow,
  repoPath: string,
  branchName: string
): Promise<Result<void, RestoreCheckoutError | LaneCompanionRestoreError>> {
  const companion = await restoreLaneCompanion(row, branchName);
  if (!companion.success) return companion;
  const refused = await restoreLaneCheckout(repoPath, row.path, branchName).catch(
    (error: unknown) => rethrowAfterRollback(error, companion.data)
  );
  if (!refused) return ok();
  await companion.data();
  return err(refused);
}

/**
 * Restore (plan §"Decisions for Phase 5"): the archived lane's checkout comes
 * back at its own path from its branch, with the archive snapshot written over
 * it uncommitted (index at HEAD), and setup runs again. The snapshot's ref is
 * released once its work is back in the checkout. A lane whose branch was
 * deleted has nothing to restore from. A lane that was nested in a companion
 * worktree gets that worktree back first, from its companion branch. An adopted checkout was never
 * removed: it is only shown again, if the user's folder is still there.
 */
export async function restoreWorktree(
  worktreeId: string
): Promise<Result<Worktree, RestoreWorktreeError>> {
  const row = findWorktreeRow(worktreeId);
  if (!row) return err({ type: 'not_found' as const });
  if (row.archivedAt === null) return err({ type: 'not_archived' as const });

  if (row.checkoutOrigin === 'adopted') {
    if (!existsSync(row.path)) return err({ type: 'checkout_missing' as const, path: row.path });
    return ok(await reopenLane(row, false));
  }

  const repoPath = getPrimaryWorktreeRow(row.workItemId).path;
  const { branchName } = row;
  if (branchName === null || !(await branchExists(repoPath, branchName))) {
    return err({ type: 'branch_missing' as const });
  }
  const checkedOut = await withWorktreeLock(
    {
      repoPaths: [repoPath, ...(row.companionRepoPath === null ? [] : [row.companionRepoPath])],
      poolPath: path.dirname(row.companionPath ?? row.path),
    },
    () => checkOutAgain(row, repoPath, branchName)
  );
  if (!checkedOut.success) return checkedOut;

  const snapshot = await readArchiveSnapshot(repoPath, row.id);
  if (snapshot !== null) {
    await restoreCheckpointCommit(row.path, snapshot);
    await releaseArchiveRefs(repoPath, [row.id]);
  }
  log.info('[worktrees] restored lane', {
    worktreeId,
    branchName: row.branchName,
    keptWork: snapshot !== null,
  });
  return ok(await reopenLane(row, true));
}
