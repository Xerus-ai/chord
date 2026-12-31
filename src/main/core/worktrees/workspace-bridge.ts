import { eq } from 'drizzle-orm';
import { err, ok, type Result } from '@shared/result';
import { releaseLaneRuns } from '@main/core/lane-runs/lane-run-registry';
import { repoIsOnDisk } from '@main/core/work-items/repo-on-disk';
import { askScriptApproval } from '@main/core/workspaces/ask-script-approval';
import type { Workspace } from '@main/core/workspaces/workspace';
import { createWorkspaceFactory } from '@main/core/workspaces/workspace-factory';
import { workspaceRegistry } from '@main/core/workspaces/workspace-registry';
import { db } from '@main/db/client';
import { workItems, workItemWorktrees, type WorkItemWorktreeRow } from '@main/db/schema-work-items';
import { log } from '@main/lib/logger';
import { selectBootWorktrees } from './boot-selection';
import { resolveLaneBundle } from './lane-bundle';
import { isAdoptedLane, resolveApprovedLaneScripts, resolveLaneRuntimeConfig } from './lane-config';
import { buildLaneEnv } from './lane-env';
import { approveBundleForLane } from './lane-run-approval';
import { repoFetchRegistry } from './repo-fetch-registry-instance';
import { resolveMainRepoPathForWorkItem } from './repo-path';

export interface BootAcquisitionSummary {
  acquired: number;
  skipped: number;
  failed: number;
}

/**
 * The `projectId` (repo fetch-service key) each currently-held worktree
 * workspace was acquired under. Recorded at acquire time and consumed at
 * release time so release never needs to re-derive it from the database and
 * a `git rev-parse` — for a legacy work item with no `repos` row, that derivation
 * shells out to git against the worktree's own checkout, which release runs
 * concurrently with removing (`archiveWorktree`, `deleteWorkItem`). Re-deriving
 * there would both do needless work and, if the checkout is already gone,
 * leak the fetch-service refcount with no way to retry.
 */
const projectIdByWorktreeId = new Map<string, string>();

const acquiringByWorktreeId = new Map<string, Promise<Workspace>>();

/** Lanes whose checkout is being taken away (`withLanesGoing`), each with how many callers do so. */
const goingWorktreeIds = new Map<string, number>();

/**
 * A lane whose registration failed when a read asked for it. Until `until`
 * reads get the same answer, so polls do not repeat it without end: briefly
 * at first, for a cause that passes, then twice as long each time it fails again.
 */
const failedByWorktreeId = new Map<string, { message: string; until: number; keptMs: number }>();
const FIRST_FAILURE_KEPT_MS = 2_000;
const FAILURE_KEPT_MAX_MS = 60_000;

const BEING_REMOVED = 'This branch is being removed.';

class LaneFolderMissingError extends Error {
  constructor(folder: string) {
    super(`Its folder is missing: ${folder}`);
  }
}

export type ResolveWorkspaceError =
  /** The lane has no checkout to read: gone, archived, not created yet, or its folder is missing. */
  | { type: 'not_found'; message: string }
  /** It has one, and Chord could not open it. */
  | { type: 'workspace_failed'; message: string };

/**
 * The workspace a lane's `git.*` and `fs.*` calls are served from. A lane not
 * registered yet (the boot pass has not come to it) is registered here and
 * waited for, so the lane a person opens goes first (devstation-i3y5.39).
 *
 * One that must not be registered is refused in words. Nothing is awaited
 * between reading its state and starting the registration, so a removal either
 * is seen here or finds the registration to wait for (`releaseWorktreeWorkspace`).
 */
export async function resolveWorkspace(
  worktreeId: string
): Promise<Result<Workspace, ResolveWorkspaceError>> {
  const held = workspaceRegistry.get(worktreeId);
  if (held) return ok(held);
  if (goingWorktreeIds.has(worktreeId)) return notFound(BEING_REMOVED);

  const pending = acquiringByWorktreeId.get(worktreeId);
  if (pending) return settleRegistration(pending);

  const lane = db
    .select({ row: workItemWorktrees, provisionStatus: workItems.provisionStatus })
    .from(workItemWorktrees)
    .innerJoin(workItems, eq(workItemWorktrees.workItemId, workItems.id))
    .where(eq(workItemWorktrees.id, worktreeId))
    .limit(1)
    .all()[0];
  if (!lane) return notFound('This branch no longer exists.');
  if (lane.row.archivedAt !== null) {
    return notFound('This branch is archived. Restore it to see its files and commits.');
  }
  // Until then its row points at the user's own repository, not at a checkout.
  if (lane.provisionStatus !== 'ready') {
    return notFound(
      lane.provisionStatus === 'failed'
        ? 'This branch could not be created, so it has no folder.'
        : 'This branch is still being created.'
    );
  }
  const failed = failedByWorktreeId.get(worktreeId);
  if (failed && Date.now() < failed.until) {
    return err({ type: 'workspace_failed' as const, message: failed.message });
  }

  const result = await settleRegistration(acquireWorktreeWorkspace(lane.row));
  if (!result.success && result.error.type === 'workspace_failed') {
    const { message } = result.error;
    const keptMs = failed
      ? Math.min(failed.keptMs * 2, FAILURE_KEPT_MAX_MS)
      : FIRST_FAILURE_KEPT_MS;
    failedByWorktreeId.set(worktreeId, { message, until: Date.now() + keptMs, keptMs });
    log.warn('[worktrees] failed to register a lane', { worktreeId, error: message, keptMs });
  }
  return result;
}

async function settleRegistration(
  registration: Promise<Workspace>
): Promise<Result<Workspace, ResolveWorkspaceError>> {
  try {
    return ok(await registration);
  } catch (error) {
    // Never remembered: looking again costs one file access, and the folder may come back.
    if (error instanceof LaneFolderMissingError) return notFound(error.message);
    const cause = error instanceof Error ? error.message : String(error);
    return err({
      type: 'workspace_failed' as const,
      message: `Chord could not open its folder: ${cause}`,
    });
  }
}

function notFound(message: string) {
  return err({ type: 'not_found' as const, message });
}

/**
 * Runs `remove`, which releases these lanes, takes their checkouts away and
 * records that in the database. Until it is done no read registers them again:
 * the rail keeps polling a lane while it goes, and a workspace opened on it
 * now would outlive it.
 */
export async function withLanesGoing<T>(
  worktreeIds: string[],
  remove: () => Promise<T>
): Promise<T> {
  for (const id of worktreeIds) goingWorktreeIds.set(id, (goingWorktreeIds.get(id) ?? 0) + 1);
  try {
    return await remove();
  } finally {
    for (const id of worktreeIds) {
      const left = (goingWorktreeIds.get(id) ?? 1) - 1;
      if (left > 0) goingWorktreeIds.set(id, left);
      else goingWorktreeIds.delete(id);
    }
  }
}

/**
 * Acquires the workspace registry entry a worktree's `git.*`/`fs.*`/`repository.*`
 * RPC calls are served from (`resolveWorkspace`), keyed by worktree id.
 *
 * The bridge owns exactly one registry ref per worktree: if one is already
 * held (another caller raced this one, or boot already acquired it), this
 * returns it as-is rather than calling `workspaceRegistry.acquire` again,
 * which would bump the refcount and require a second matching release.
 */
export async function acquireWorktreeWorkspace(row: WorkItemWorktreeRow): Promise<Workspace> {
  const existing = workspaceRegistry.get(row.id);
  if (existing) return existing;

  // Boot acquisition and a create path can reach the same worktree at once;
  // both would pass the `get` check above and take a second registry ref and
  // fetch-service ref that no release ever gives back. Share the pending one.
  const pending = acquiringByWorktreeId.get(row.id);
  if (pending) return pending;
  // Create, Restore and Adopt come here directly, and can overlap a delete.
  if (goingWorktreeIds.has(row.id)) throw new Error(BEING_REMOVED);

  failedByWorktreeId.delete(row.id);
  const acquisition = acquireWorktreeWorkspaceOnce(row).finally(() => {
    acquiringByWorktreeId.delete(row.id);
  });
  acquiringByWorktreeId.set(row.id, acquisition);
  return acquisition;
}

async function acquireWorktreeWorkspaceOnce(row: WorkItemWorktreeRow): Promise<Workspace> {
  if (!(await repoIsOnDisk(row.path))) throw new LaneFolderMissingError(row.path);
  const [workItem] = await db
    .select()
    .from(workItems)
    .where(eq(workItems.id, row.workItemId))
    .limit(1);
  if (!workItem) {
    throw new Error(`Worktree ${row.id} references missing work item ${row.workItemId}`);
  }
  const mainRepoPath = await resolveMainRepoPathForWorkItem(workItem, row);
  const projectId = workItem.repoId ?? mainRepoPath;
  // `.chord.json` at the lane's target ref — never the checkout's own copy,
  // which the agent working in it can edit. Only what executes nothing is
  // read here; scripts are resolved, approval-checked, when they run.
  const config = await resolveLaneRuntimeConfig(row);
  const laneEnv = await buildLaneEnv(row.id);
  const targetBranch = laneEnv.CHORD_DEFAULT_BRANCH;

  // Fetching is per-repository, not per-worktree — see repo-fetch-registry.ts.
  // Acquired before the workspace so the factory never creates its own.
  const fetchService = repoFetchRegistry.acquire(projectId, mainRepoPath);

  try {
    const workspace = await workspaceRegistry.acquire(
      row.id,
      projectId,
      createWorkspaceFactory(
        row.id,
        { kind: 'local' },
        {
          workDir: row.path,
          projectId,
          settings: {
            getRemote: async () => config.remote ?? 'origin',
            getDefaultBranch: async () => targetBranch,
          },
          laneEnv,
          resolveScripts: () => resolveApprovedLaneScripts(row.id),
          tmux: config.tmux,
          logPrefix: '[worktrees]',
          fetchService,
        }
      )
    );
    projectIdByWorktreeId.set(row.id, projectId);
    return workspace;
  } catch (error) {
    repoFetchRegistry.release(projectId);
    throw error;
  }
}

/**
 * Asks, before a lane goes, about a teardown script the user has not
 * approved; the workspace's teardown then runs it only if approved now.
 * Best effort, like teardown itself: removing the lane is what the user
 * asked for, so a failure here is logged and removal goes on.
 */
async function askAboutUnapprovedTeardown(worktreeId: string): Promise<void> {
  try {
    // No teardown runs in an adopted checkout, so there is nothing to ask about.
    if (isAdoptedLane(worktreeId)) return;
    const lane = await resolveLaneBundle(worktreeId);
    if (!lane.bundle?.content.chord.teardown) return;
    await approveBundleForLane(
      {
        laneId: worktreeId,
        repoId: lane.repoId,
        repoPath: lane.sourcePath,
        ref: lane.targetRef,
        remoteUrl: lane.remoteUrl,
        claudeSource: lane.claudeSource,
        bundle: lane.bundle,
      },
      askScriptApproval
    );
  } catch (error) {
    log.warn(
      '[worktrees] could not ask about the teardown script; it runs only if already approved',
      {
        worktreeId,
        error: String(error),
      }
    );
  }
}

/**
 * Releases the workspace registry entry a worktree was using, and its share
 * of the repo's fetch service. A no-op if nothing is currently held for this
 * worktree (already released, or never acquired).
 *
 * First, whether or not a workspace is held, the lane's run scripts and test
 * are stopped (awaited): every path that removes or re-points a checkout
 * comes through here, and a checkout is never removed under a running
 * process — nor a teardown run beside one.
 *
 * A registration still in flight is waited for: it would finish after this
 * and leave a workspace on a checkout that is gone.
 */
export async function releaseWorktreeWorkspace(worktreeId: string): Promise<void> {
  await releaseLaneRuns(worktreeId);
  // Settled either way; whoever started it reports its failure.
  await Promise.allSettled([acquiringByWorktreeId.get(worktreeId)]);
  failedByWorktreeId.delete(worktreeId);
  if (!workspaceRegistry.get(worktreeId)) return;

  await askAboutUnapprovedTeardown(worktreeId);
  // Taken before the release: a lane pointed at another folder can be
  // registered again while its old workspace is still being torn down.
  const projectId = projectIdByWorktreeId.get(worktreeId);
  projectIdByWorktreeId.delete(worktreeId);
  try {
    await workspaceRegistry.release(worktreeId, 'terminate');
  } finally {
    if (projectId) repoFetchRegistry.release(projectId);
  }
  if (!projectId) {
    log.warn(
      '[worktrees] released a workspace with no recorded projectId; fetch-service refcount unchanged',
      {
        worktreeId,
      }
    );
  }
}

/**
 * Acquires a workspace for every non-archived worktree of every active work
 * item, on app boot. Setup never runs from here: it is lane state
 * (`lane-setup.ts`), run once after a checkout is created and on Retry.
 *
 * Per-row isolation, deliberately following the warn-and-continue precedent
 * in `deleteWorkItem`: the dev DB alone has work items pointing at deleted
 * temp e2e repos and at a home-directory path that is not a repo at all. One
 * stale row must not take down every other item's Explorer or Source
 * Control, so a row with no `.git` is skipped, and any other failure is
 * logged and the loop continues.
 *
 * Each lane goes through `resolveWorkspace` by its id: a lane somebody opened
 * meanwhile is not registered twice, and one archived meanwhile is left alone.
 */
export async function acquireActiveWorktreeWorkspaces(): Promise<BootAcquisitionSummary> {
  const rows = await db
    .select({
      worktree: workItemWorktrees,
      workItemStatus: workItems.status,
      provisionStatus: workItems.provisionStatus,
    })
    .from(workItemWorktrees)
    .innerJoin(workItems, eq(workItemWorktrees.workItemId, workItems.id));

  const eligible = selectBootWorktrees(
    rows.map((r) => ({
      worktreeId: r.worktree.id,
      workItemId: r.worktree.workItemId,
      path: r.worktree.path,
      archivedAt: r.worktree.archivedAt,
      workItemStatus: r.workItemStatus,
      provisionStatus: r.provisionStatus,
    }))
  );

  const summary: BootAcquisitionSummary = { acquired: 0, skipped: 0, failed: 0 };

  for (const candidate of eligible) {
    const lane = await resolveWorkspace(candidate.worktreeId);
    if (lane.success) {
      summary.acquired += 1;
    } else if (lane.error.type === 'not_found') {
      log.warn('[worktrees] skipping boot acquisition', {
        worktreeId: candidate.worktreeId,
        path: candidate.path,
        reason: lane.error.message,
      });
      summary.skipped += 1;
    } else {
      summary.failed += 1;
    }
  }

  log.info('[worktrees] boot acquisition complete', summary);
  return summary;
}
