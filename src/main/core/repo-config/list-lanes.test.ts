import { expect, it, vi } from 'vitest';
import { db } from '@main/db/client';
import { repos, workItems, workItemWorktrees } from '@main/db/schema-work-items';
import { repoSettingsController } from './controller';

vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

/**
 * Settings › Run & test names a skipped setup by where the checkout came from: only a lane Chord
 * made can have had it declined (devstation-eu3h.2). Without the origin it would tell the owner of
 * an adopted checkout that they chose Don't run.
 */
it('says which of the repository’s lanes are checkouts the user adopted', async () => {
  db.insert(repos).values({ id: 'repo-1', path: '/repo', alias: 'repo' }).run();
  for (const origin of ['adopted', 'chord'] as const) {
    db.insert(workItems)
      .values({ id: `item-${origin}`, name: origin, repoId: 'repo-1', repoPath: '/repo' })
      .run();
    db.insert(workItemWorktrees)
      .values({
        id: `lane-${origin}`,
        workItemId: `item-${origin}`,
        path: `/lanes/${origin}`,
        isPrimary: 1,
        setupStatus: 'skipped',
        checkoutOrigin: origin,
      })
      .run();
  }

  const result = await repoSettingsController.listLanes('repo-1');

  expect(
    result.data.lanes.map(({ id, setupStatus, checkoutOrigin }) => [
      id,
      setupStatus,
      checkoutOrigin,
    ])
  ).toEqual([
    ['lane-adopted', 'skipped', 'adopted'],
    ['lane-chord', 'skipped', 'chord'],
  ]);
});
