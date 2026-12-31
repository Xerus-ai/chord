import fs from 'node:fs';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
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
const { LocalExecutionContext } = await import(
  '@main/core/execution-context/local-execution-context'
);
const { repos, workItems, workItemWorktrees } = await import('@main/db/schema-work-items');
const { addLane, createLaneRepo, insertRepoAndItems, readLaneRow, removeLaneRepo, REPO_ID } =
  await import('@main/core/lane-runs/_testing/lane-run-fixture');
const { gitController } = await import('@main/core/git/controller');
const { filesController } = await import('@main/core/fs/controller');
const { workspaceRegistry } = await import('@main/core/workspaces/workspace-registry');
const { archiveWorktree } = await import('./archive-worktree');
const { deleteWorktree } = await import('./delete-worktree');
const { deleteWorkItem } = await import('@main/core/work-items/work-item-crud');
const { repoFetchRegistry } = await import('./repo-fetch-registry-instance');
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

  // A new lane is read the moment it says it is ready, just before create registers it.
  it('shares its registration with a create or restore that comes right after', async () => {
    const read = readLog(LAST);
    await acquireWorktreeWorkspace(readLaneRow(LAST));

    expect((await read).success).toBe(true);
    expect(workspaceRegistry.refCount(LAST)).toBe(1);
    await releaseWorktreeWorkspace(LAST);
    expect(workspaceRegistry.refCount(LAST)).toBe(0);
    // One left over would keep fetching the repository until the app closes.
    expect(repoFetchRegistry.refCount(REPO_ID)).toBe(0);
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

  it('says that its folder is not a git checkout, when it is there without .git', async () => {
    fs.rmSync(path.join(lastPath, '.git'));

    expect((await readRefusal(LAST)).message).toBe(`Its folder is not a git checkout: ${lastPath}`);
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
  /** Asks for the lane over and over, as the rail's polls do, until `done` settles. */
  async function askUntil(done: Promise<unknown>, ask: () => Promise<unknown>): Promise<void> {
    let settled = false;
    void done.finally(() => {
      settled = true;
    });
    while (!settled) {
      await ask();
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  it.each([
    ['archived', () => archiveWorktree(LAST)],
    ['deleted', () => deleteWorktree(LAST)],
    ['deleted with its work item', () => deleteWorkItem(ITEM_ID)],
  ])('is not brought back when %s with a registration in flight', async (_what, remove) => {
    const inFlight = readLog(LAST);
    const removal = remove();
    await askUntil(removal, () => readLog(LAST));
    await inFlight;

    expect((await removal).success).toBe(true);
    expect(fs.existsSync(lastPath)).toBe(false);
    expect(workspaceRegistry.get(LAST)).toBeUndefined();
  });

  // Restore pressed while a delete of the same lane runs.
  it('is not registered by a restore that overlaps its delete', async () => {
    const row = readLaneRow(LAST);
    await acquireWorktreeWorkspace(row);
    const removal = deleteWorktree(LAST);
    while (workspaceRegistry.get(LAST)) await new Promise((r) => setImmediate(r));
    await askUntil(removal, () => Promise.allSettled([acquireWorktreeWorkspace(row)]));

    expect((await removal).success).toBe(true);
    expect(workspaceRegistry.refCount(LAST)).toBe(0);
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

  // "Point this lane at the folder" releases the lane while the rail polls it.
  it('keeps one registration when it is read again during its teardown', async () => {
    await readLog(LAST);
    const release = releaseWorktreeWorkspace(LAST);
    while (workspaceRegistry.get(LAST)) await new Promise((r) => setImmediate(r));
    const read = readLog(LAST);
    await release;

    expect((await read).success).toBe(true);
    expect(workspaceRegistry.refCount(LAST)).toBe(1);
    expect(repoFetchRegistry.refCount(REPO_ID)).toBe(1);
    await releaseWorktreeWorkspace(LAST);
    expect(repoFetchRegistry.refCount(REPO_ID)).toBe(0);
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

  // A pass at boot can meet a failure that is over by the time a person opens the lane.
  it.each([
    ['another read', async () => void (await readRefusal(LAST))],
    [
      'the boot pass',
      async () =>
        expect(await acquireActiveWorktreeWorkspaces()).toEqual({
          acquired: 2,
          skipped: 0,
          failed: 1,
        }),
    ],
  ])('does not refuse the next read after it failed for %s', async (_who, meetFailure) => {
    breakRepository();
    await meetFailure();
    expect((await readRefusal(LAST)).message).toMatch(/^Chord could not open its folder: /);

    mendRepository();
    expect((await readLog(LAST)).success).toBe(true);
  });

  it('is told in words when the database fails, and does not stop the boot pass', async () => {
    const boot = acquireActiveWorktreeWorkspaces();
    while (!workspaceRegistry.get('lane-1')) await new Promise((r) => setImmediate(r));
    db.run(sql`ALTER TABLE work_item_worktrees RENAME TO work_item_worktrees_away`);
    try {
      expect(await boot).toEqual({ acquired: 1, skipped: 0, failed: 2 });
      const commit = await gitController.commit(REPO_ID, LAST, 'message');
      expect(commit.success ? null : commit.error.type).toBe('workspace_failed');
    } finally {
      db.run(sql`ALTER TABLE work_item_worktrees_away RENAME TO work_item_worktrees`);
    }
  });
});

describe('a git command that never ends while a lane is being registered', () => {
  let ending: AbortController;
  let hung: Promise<{ limit: number | undefined }>;
  /** What the hung command's own time limit is cut to, so a test need not sit it out. */
  let cutLimitTo: number | undefined;

  /** The registration's first `git ls-tree` becomes a real process that waits for ever. */
  beforeEach(() => {
    ending = new AbortController();
    cutLimitTo = undefined;
    const exec = LocalExecutionContext.prototype.exec;
    hung = new Promise((started) => {
      vi.spyOn(LocalExecutionContext.prototype, 'exec').mockImplementation(function (
        this: InstanceType<typeof LocalExecutionContext>,
        command,
        args = [],
        opts = {}
      ) {
        if (args[0] !== 'ls-tree') return exec.call(this, command, args, opts);
        vi.mocked(LocalExecutionContext.prototype.exec).mockRestore();
        started({ limit: opts.timeout });
        return exec.call(this, process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
          ...opts,
          timeout: opts.timeout && (cutLimitTo ?? opts.timeout),
          signal: opts.signal ? AbortSignal.any([opts.signal, ending.signal]) : ending.signal,
        });
      });
    });
  });

  afterEach(() => ending.abort());

  it.each([
    ['archive', () => archiveWorktree(LAST)],
    ['delete', () => deleteWorktree(LAST)],
  ])('does not hold up %s', async (_what, remove) => {
    const read = readLog(LAST);
    await hung;

    expect((await remove()).success).toBe(true);
    expect((await read).success).toBe(false);
    ending.abort();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(workspaceRegistry.refCount(LAST)).toBe(0);
    expect(repoFetchRegistry.refCount(REPO_ID)).toBe(0);
  });

  it('is stopped after 30 seconds and told in words, and the next read tries again', async () => {
    cutLimitTo = 300;
    const read = readRefusal(LAST);
    expect((await hung).limit).toBe(30_000);

    expect((await read).message).toBe(
      'Chord could not open its folder: git did not answer in time.'
    );
    expect((await readLog(LAST)).success).toBe(true);
  });
});
