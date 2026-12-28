import { beforeAll, describe, expect, it, vi } from 'vitest';

/** A real SQLite database built from the shipped migrations. */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { db } = await import('@main/db/client');
const { agentSessions, repos, workItems } = await import('@main/db/schema-work-items');
const { readOwnedExternalSessionIds } = await import('./owned-sessions');

const WORK_ITEM = 'wi-ledger';
const OTHER_WORK_ITEM = 'wi-other';

beforeAll(async () => {
  await db.insert(repos).values({ id: 'r-1', alias: 'ledger', path: '/work/ledger' });
  await db.insert(workItems).values([
    { id: WORK_ITEM, repoId: 'r-1', repoPath: '/work/ledger-lane', name: 'Ledger' },
    { id: OTHER_WORK_ITEM, repoId: 'r-1', repoPath: '/work/other-lane', name: 'Other' },
  ]);
});

describe('readOwnedExternalSessionIds', () => {
  it("is every agent-side id Chord's sessions hold, in any work item", async () => {
    await db.insert(agentSessions).values([
      {
        id: 's1',
        workItemId: WORK_ITEM,
        kind: 'chat',
        externalSessionId: 'claude-1',
        status: 'done',
      },
      {
        id: 's2',
        workItemId: OTHER_WORK_ITEM,
        kind: 'terminal',
        externalSessionId: 'claude-2',
        status: 'active',
      },
      { id: 's3', workItemId: WORK_ITEM, kind: 'chat', externalSessionId: null, status: 'active' },
    ]);
    expect(readOwnedExternalSessionIds()).toEqual(new Set(['claude-1', 'claude-2']));
  });
});
