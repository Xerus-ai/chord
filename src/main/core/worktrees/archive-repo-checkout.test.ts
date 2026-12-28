import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A lane row can hold a repository's own checkout: a work item from before
 * worktrees keeps the repo root as its first lane, which becomes a secondary
 * one when another is promoted. That folder is the user's, and a registered
 * repository can itself be a linked worktree, so archiving the lane must not
 * remove it. A real repository; Electron's keychain and the database are the
 * substitutes the other worktree suites use.
 */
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
const { addLane, createLaneRepo, git, insertRepoAndItems, readLaneRow, removeLaneRepo } =
  await import('@main/core/lane-runs/_testing/lane-run-fixture');
const { archiveWorktree } = await import('./archive-worktree');
const { removeLaneCheckout } = await import('./remove-lane-checkout');

let repo: Awaited<ReturnType<typeof createLaneRepo>>;
let userCheckout: string;

beforeEach(async () => {
  db.delete(workItemWorktrees).run();
  db.delete(workItems).run();
  db.delete(repos).run();
  repo = await createLaneRepo('chord-archive-repo-checkout-');
  userCheckout = path.join(repo.root, 'user-feature');
  await git(['worktree', 'add', '-b', 'user-feature', userCheckout, 'main'], repo.repoDir);
  insertRepoAndItems(userCheckout, ['item-a']);
  await addLane({ repo, laneId: 'lane-new', workItemId: 'item-a', dir: 'new' });
  db.insert(workItemWorktrees)
    .values({ id: 'legacy', workItemId: 'item-a', path: userCheckout, isPrimary: 0 })
    .run();
  writeFileSync(path.join(userCheckout, 'wip.md'), 'not committed\n');
});

afterEach(async () => {
  await removeLaneRepo(repo);
});

function expectUserCheckoutKept(): void {
  expect(existsSync(path.join(userCheckout, '.git'))).toBe(true);
  expect(readFileSync(path.join(userCheckout, 'wip.md'), 'utf8')).toBe('not committed\n');
}

describe("a lane that holds a repository's own checkout", () => {
  it('is not archived when the folder is a registered repository', async () => {
    const result = await archiveWorktree('legacy');

    expect(result).toEqual({
      success: false,
      error: { type: 'repo_checkout', path: userCheckout },
    });
    expectUserCheckoutKept();
    expect(readLaneRow('legacy').archivedAt).toBeNull();
  });

  it('is not archived when the repository is registered under another spelling of the folder', async () => {
    const alias = path.join(repo.root, 'alias');
    symlinkSync(userCheckout, alias, 'junction');
    db.update(repos).set({ path: alias }).run();

    const result = await archiveWorktree('legacy');

    expect(result.success ? null : result.error.type).toBe('repo_checkout');
    expectUserCheckoutKept();
  });

  it('is not archived when the folder is a main checkout nobody registered', async () => {
    db.update(workItemWorktrees)
      .set({ path: repo.repoDir })
      .where(eq(workItemWorktrees.id, 'legacy'))
      .run();

    const result = await archiveWorktree('legacy');

    expect(result).toEqual({
      success: false,
      error: { type: 'repo_checkout', path: repo.repoDir },
    });
    expect(readLaneRow('legacy').archivedAt).toBeNull();
  });

  it('is left in place by the removal every caller shares', async () => {
    await removeLaneCheckout(readLaneRow('legacy'));
    expectUserCheckoutKept();
  });

  it('is only marked archived when the user adopted it: nothing is removed', async () => {
    db.update(workItemWorktrees)
      .set({ checkoutOrigin: 'adopted' })
      .where(eq(workItemWorktrees.id, 'legacy'))
      .run();

    expect((await archiveWorktree('legacy')).success).toBe(true);
    expectUserCheckoutKept();
    expect(readLaneRow('legacy').archivedAt).not.toBeNull();
  });
});
