import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * devstation-i3y5.39: a git or file call for a lane the boot pass has not
 * reached registers that lane and waits, and a lane that must not be
 * registered says why in words. Real repository, real lanes, the real RPC
 * handlers; Electron's keychain and the database are the substitutes the
 * other worktree suites use.
 */
vi.mock('electron', () => import('@main/core/account/_testing/test-keychain-electron'));
vi.mock('@main/db/client', () => import('@main/db/_testing/test-db-client'));

const { db } = await import('@main/db/client');
const { repos, workItems, workItemWorktrees } = await import('@main/db/schema-work-items');
const { addLane, createLaneRepo, insertRepoAndItems, readLaneRow, removeLaneRepo, REPO_ID } =
  await import('@main/core/lane-runs/_testing/lane-run-fixture');
const { gitController } = await import('@main/core/git/controller');
const { filesController } = await import('@main/core/fs/controller');
const { workspaceRegistry } = await import('@main/core/workspaces/workspace-registry');
const { archiveWorktree } = await import('./archive-worktree');
const { deleteWorktree } = await import('./delete-worktree');
const { restoreWorktree } = await import('./restore-worktree');
const { acquireActiveWorktreeWorkspaces, acquireWorktreeWorkspace, releaseWorktreeWorkspace } =
  await import('./workspace-bridge');

const ITEM_ID = 'item-1';
const LANES = ['lane-1', 'lane-2', 'lane-3'];
const LAST = 'lane-3';

let repo: Awaited<ReturnType<typeof createLaneRepo>>;
let lastPath: string;

const readLog = (laneId: string) => gitController.getLog(REPO_ID, laneId, 5);

async function readRefusal(laneId: string): Promise<{ type: string; message?: string }> {
  const result = await readLog(laneId);
  if (result.success) throw new Error(`the read of ${laneId} went through`);
  return result.error;
}

beforeEach(async () => {
  repo = await createLaneRepo('chord-resolve-workspace-');
  insertRepoAndItems(repo.repoDir, [ITEM_ID]);
  for (const [index, laneId] of LANES.entries()) {
    lastPath = await addLane({
      repo,
      laneId,
      workItemId: ITEM_ID,
      dir: laneId,
      isPrimary: index === 0,
    });
  }
});

afterEach(async () => {
  vi.useRealTimers();
  for (const laneId of LANES) await releaseWorktreeWorkspace(laneId);
  db.delete(workItemWorktrees).run();
  db.delete(workItems).run();
  db.delete(repos).run();
  await removeLaneRepo(repo);
});

describe('a call for a lane the boot pass has not reached', () => {
  it('reads its commits and its files', async () => {
    const log = await readLog(LAST);
    const files = await filesController.listFiles(REPO_ID, 'lane-2', '');

    expect(log.success && log.data.commits.map((commit) => commit.subject)).toEqual(['scripts']);
    expect(files.success && files.data.entries.map((entry) => entry.path)).toContain('scripts');
  });

  it('takes one registration for two reads at once', async () => {
    const both = await Promise.all([readLog(LAST), gitController.getFullStatus(REPO_ID, LAST)]);

    expect(both.map((result) => result.success)).toEqual([true, true]);
    expect(workspaceRegistry.refCount(LAST)).toBe(1);
    // A second registration would leave the lane held after its one release.
    await releaseWorktreeWorkspace(LAST);
    expect(workspaceRegistry.get(LAST)).toBeUndefined();
  });

  it('shares the registration with a boot pass that runs meanwhile', async () => {
    const boot = acquireActiveWorktreeWorkspaces();
    const log = await readLog(LAST);

    expect(log.success).toBe(true);
    expect(await boot).toEqual({ acquired: 3, skipped: 0, failed: 0 });
    expect(LANES.map((laneId) => workspaceRegistry.refCount(laneId))).toEqual([1, 1, 1]);
  });
});

describe('a lane that must not be registered', () => {
  it('says that it is archived', async () => {
    expect((await archiveWorktree(LAST)).success).toBe(true);

    expect(await readRefusal(LAST)).toEqual({
      type: 'not_found',
      message: 'This branch is archived. Restore it to see its files and commits.',
    });
    expect(workspaceRegistry.get(LAST)).toBeUndefined();
  });

  it('says that an archived folder of the user’s own is archived, though it is still there', async () => {
    db.update(workItemWorktrees)
      .set({ checkoutOrigin: 'adopted', archivedAt: 1 })
      .where(eq(workItemWorktrees.id, LAST))
      .run();

    expect((await readRefusal(LAST)).message).toMatch(/archived/);
    expect(workspaceRegistry.get(LAST)).toBeUndefined();
  });

  it('says that it no longer exists', async () => {
    expect((await readRefusal('no-such-lane')).message).toBe('This branch no longer exists.');
  });

  it('says that its folder is missing, and reads it once the folder is back', async () => {
    const away = `${lastPath}-away`;
    fs.renameSync(lastPath, away);

    expect((await readRefusal(LAST)).message).toBe(`Its folder is missing: ${lastPath}`);
    expect(workspaceRegistry.get(LAST)).toBeUndefined();

    fs.renameSync(away, lastPath);
    expect((await readLog(LAST)).success).toBe(true);
  });

  // Its row still points at the user's repository: registered now, the lane
  // would serve that folder for good.
  it('says that it is still being created, and reads its own checkout once it is', async () => {
    db.update(workItems)
      .set({ provisionStatus: 'provisioning' })
      .where(eq(workItems.id, ITEM_ID))
      .run();
    db.update(workItemWorktrees)
      .set({ path: repo.repoDir })
      .where(eq(workItemWorktrees.id, LAST))
      .run();
    expect((await readRefusal(LAST)).message).toMatch(/still being created/);

    db.update(workItems).set({ provisionStatus: 'ready' }).where(eq(workItems.id, ITEM_ID)).run();
    db.update(workItemWorktrees)
      .set({ path: lastPath })
      .where(eq(workItemWorktrees.id, LAST))
      .run();
    expect((await readLog(LAST)).success).toBe(true);
    expect(workspaceRegistry.get(LAST)?.path).toBe(lastPath);
  });
});

describe('a lane that goes while it is being read', () => {
  /** Reads the lane over and over, as the rail's polls do, until `done` settles. */
  async function readUntil(done: Promise<unknown>): Promise<void> {
    let settled = false;
    void done.finally(() => {
      settled = true;
    });
    while (!settled) {
      await readLog(LAST);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  it.each([
    ['archived', () => archiveWorktree(LAST)],
    ['deleted', () => deleteWorktree(LAST)],
  ])('is not brought back when %s with a registration in flight', async (_what, remove) => {
    const inFlight = readLog(LAST);
    const removal = remove();
    await readUntil(removal);
    await inFlight;

    expect((await removal).success).toBe(true);
    expect(fs.existsSync(lastPath)).toBe(false);
    expect(workspaceRegistry.get(LAST)).toBeUndefined();
  });

  it('is not registered by a boot pass that listed it before it was archived', async () => {
    db.update(workItemWorktrees)
      .set({ checkoutOrigin: 'adopted' })
      .where(eq(workItemWorktrees.id, LAST))
      .run();
    const boot = acquireActiveWorktreeWorkspaces();
    // Its first lane is in, so the pass holds its list and has not come to the last one.
    while (!workspaceRegistry.get('lane-1')) await new Promise((r) => setImmediate(r));
    db.update(workItemWorktrees).set({ archivedAt: 1 }).where(eq(workItemWorktrees.id, LAST)).run();

    expect(await boot).toEqual({ acquired: 2, skipped: 1, failed: 0 });
    expect(workspaceRegistry.get(LAST)).toBeUndefined();
  });

  it('is read again after Restore', async () => {
    await archiveWorktree(LAST);
    await readRefusal(LAST);

    expect((await restoreWorktree(LAST)).success).toBe(true);
    expect((await readLog(LAST)).success).toBe(true);
    await vi.waitFor(() => expect(readLaneRow(LAST).setupStatus).toBe('ok'), { timeout: 15_000 });
  });
});

describe('a registration that fails', () => {
  /** A lane from before target refs were kept asks its repository for the default, which is gone. */
  function setRepository(repoPath: string, targetRef: string | null): void {
    db.update(repos).set({ path: repoPath }).where(eq(repos.id, REPO_ID)).run();
    db.update(workItemWorktrees).set({ targetRef }).where(eq(workItemWorktrees.id, LAST)).run();
  }
  const breakRepository = () => setRepository(path.join(repo.root, 'gone'), null);
  const mendRepository = () => setRepository(repo.repoDir, 'main');

  it('is not repeated on the next reads, and is tried again a minute later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    breakRepository();
    const first = await readRefusal(LAST);
    expect(first.message).toMatch(/^Chord could not open its folder: /);

    // The cause is gone, so a read that went through would have tried again.
    mendRepository();
    expect(await readRefusal(LAST)).toEqual(first);

    vi.setSystemTime(Date.now() + 61_000);
    expect((await readLog(LAST)).success).toBe(true);
  });

  it('is forgotten once the lane is registered another way', async () => {
    breakRepository();
    await readRefusal(LAST);
    mendRepository();

    await acquireWorktreeWorkspace(readLaneRow(LAST));
    await releaseWorktreeWorkspace(LAST);

    expect((await readLog(LAST)).success).toBe(true);
  });
});
