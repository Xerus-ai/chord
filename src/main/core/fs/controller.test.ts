import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The test keychain stands in for `electron`, which the controller's import graph reaches. */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { db } = await import('@main/db/client');
const { repos, workItems, workItemWorktrees } = await import('@main/db/schema-work-items');
const fixture = await import('@main/core/lane-runs/_testing/lane-run-fixture');
const { releaseWorktreeWorkspace } = await import('@main/core/worktrees/workspace-bridge');
const { workspaceRegistry } = await import('@main/core/workspaces/workspace-registry');
const { LocalFileSystem } = await import('./impl/local-fs');
const { filesController } = await import('./controller');

describe('filesController', () => {
  // Every other procedure names a file relative to the workspace and goes
  // through the provider's containment check; a copy from any path on the
  // machine has no place on this surface.
  it('offers workspace-relative procedures only', () => {
    expect(Object.keys(filesController).sort()).toEqual([
      'fileExists',
      'listFiles',
      'readFile',
      'readImage',
      'removeFile',
      'searchFiles',
      'statFile',
      'watchSetPaths',
      'watchStop',
      'writeFile',
    ]);
  });
});

describe('watching a lane that is still being registered (devstation-i3y5.39)', () => {
  const LANE_ID = 'lane-watched';
  let repo: Awaited<ReturnType<typeof fixture.createLaneRepo>>;
  let checkout: string;

  beforeEach(async () => {
    repo = await fixture.createLaneRepo('chord-fs-watch-');
    fixture.insertRepoAndItems(repo.repoDir, ['item-watched']);
    checkout = await fixture.addLane({
      repo,
      laneId: LANE_ID,
      workItemId: 'item-watched',
      dir: 'watched',
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await filesController.watchStop(fixture.REPO_ID, LANE_ID, 'explorer');
    await releaseWorktreeWorkspace(LANE_ID);
    db.delete(workItemWorktrees).run();
    db.delete(workItems).run();
    db.delete(repos).run();
    await fixture.removeLaneRepo(repo);
  });

  // The user left the panel before the lane was ready. A watcher started now
  // is never stopped, and on Windows it keeps the lane's folder.
  it('starts no watcher when the watch was stopped meanwhile', async () => {
    const started = vi.spyOn(LocalFileSystem.prototype, 'watch');

    const watching = filesController.watchSetPaths(fixture.REPO_ID, LANE_ID, [''], 'explorer');
    await filesController.watchStop(fixture.REPO_ID, LANE_ID, 'explorer');

    expect((await watching).success).toBe(true);
    expect(workspaceRegistry.get(LANE_ID)).toBeDefined();
    expect(started).not.toHaveBeenCalled();
  });

  it('starts one watcher when the watch was asked for again meanwhile', async () => {
    const started = vi.spyOn(LocalFileSystem.prototype, 'watch');

    const first = filesController.watchSetPaths(fixture.REPO_ID, LANE_ID, [''], 'explorer');
    await filesController.watchStop(fixture.REPO_ID, LANE_ID, 'explorer');
    const second = filesController.watchSetPaths(fixture.REPO_ID, LANE_ID, [''], 'explorer');

    expect([(await first).success, (await second).success]).toEqual([true, true]);
    expect(started).toHaveBeenCalledTimes(1);
  });

  // Nothing asks for the watch again: the panel asked once, when it opened.
  it('starts the watch once the lane can be registered, unless it was stopped', async () => {
    const started = vi.spyOn(LocalFileSystem.prototype, 'watch');
    fs.renameSync(checkout, `${checkout}-away`);
    const refused = [
      await filesController.watchSetPaths(fixture.REPO_ID, LANE_ID, [''], 'explorer'),
      await filesController.watchSetPaths(fixture.REPO_ID, LANE_ID, [''], 'preview'),
    ];
    expect(refused.map((result) => result.success)).toEqual([false, false]);
    await filesController.watchStop(fixture.REPO_ID, LANE_ID, 'preview');

    fs.renameSync(`${checkout}-away`, checkout);
    expect((await filesController.listFiles(fixture.REPO_ID, LANE_ID, '')).success).toBe(true);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it('starts no watch once the lane is registered, when every one was stopped', async () => {
    const started = vi.spyOn(LocalFileSystem.prototype, 'watch');
    fs.renameSync(checkout, `${checkout}-away`);
    await filesController.watchSetPaths(fixture.REPO_ID, LANE_ID, [''], 'explorer');
    await filesController.watchStop(fixture.REPO_ID, LANE_ID, 'explorer');

    fs.renameSync(`${checkout}-away`, checkout);
    expect((await filesController.listFiles(fixture.REPO_ID, LANE_ID, '')).success).toBe(true);
    expect(started).not.toHaveBeenCalled();
  });
});
