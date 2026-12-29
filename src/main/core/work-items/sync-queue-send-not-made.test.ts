import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sends that throw before any request is made (devstation-tv8n.34). A fault of
 * the app's own state defers the cycle and costs no row a retry: charged to the
 * rows, one unreadable session would end as "N failed". A payload that cannot
 * be parsed is the row's own fault, and fails it at once.
 *
 * Real SQLite from the shipped migrations; the real client and account service.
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
const { syncQueue } = await import('@main/db/schema-sync');
const { cloudApiBase, cloudFetch } = await import('./cloud-work-items-client');
const { ATTEMPTED_NO_BACKOFF } = await import('./sync-queue-entities');
const { processSyncRow } = await import('./sync-queue-process-row');
const { sendSyncOperation } = await import('./sync-queue-send');

const originalApiUrl = process.env.CHORD_CLOUD_API_URL;
const DEFERRED = { proceed: false, delivered: false };
// Claimed, so no longer null (devstation-tv8n.28), but it owes no backoff.
const UNTOUCHED = {
  status: 'pending',
  retryCount: 0,
  lastAttemptedAt: ATTEMPTED_NO_BACKOFF,
  errorMessage: null,
};

function queuedCreate(payload: string) {
  return db
    .insert(syncQueue)
    .values({ entityType: 'work_item', operation: 'create', entityId: 'w-not-made', payload })
    .returning()
    .get();
}

beforeEach(() => {
  db.delete(syncQueue).run();
});

afterAll(() => {
  if (originalApiUrl === undefined) delete process.env.CHORD_CLOUD_API_URL;
  else process.env.CHORD_CLOUD_API_URL = originalApiUrl;
});

describe('a send the app could not make', () => {
  it('defers when no server address is configured', async () => {
    delete process.env.CHORD_CLOUD_API_URL;
    const outcome = await processSyncRow(queuedCreate('{}'), async () => {
      await fetch(`${cloudApiBase()}/work-items`);
      return { ok: true };
    });

    expect(outcome).toEqual(DEFERRED);
    expect(db.select().from(syncQueue).get()).toMatchObject(UNTOUCHED);
  });

  it('defers a create that has no organization to go to', async () => {
    const outcome = await processSyncRow(queuedCreate('{}'), (row) =>
      sendSyncOperation(row, null, () => {})
    );

    expect(outcome).toEqual(DEFERRED);
    expect(db.select().from(syncQueue).get()).toMatchObject(UNTOUCHED);
  });

  it('defers when the stored session cannot be read', async () => {
    db.run(sql.raw('DROP TABLE kv'));
    const outcome = await processSyncRow(queuedCreate('{}'), async () => {
      await cloudFetch('/work-items');
      return { ok: true };
    });

    expect(outcome).toEqual(DEFERRED);
    expect(db.select().from(syncQueue).get()).toMatchObject(UNTOUCHED);
  });
});

describe('a row whose payload cannot be parsed', () => {
  it('fails on the first attempt and lets the rows behind it go', async () => {
    const outcome = await processSyncRow(queuedCreate('{'), (row) =>
      sendSyncOperation(row, 'org-not-made', () => {})
    );

    expect(outcome).toEqual({ proceed: true, delivered: false });
    expect(db.select().from(syncQueue).get()).toMatchObject({ status: 'failed', retryCount: 1 });
  });
});
