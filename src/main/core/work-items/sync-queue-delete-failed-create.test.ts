import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A deleted work item is never created in the cloud again (devstation-tv8n.28).
 * A create that had already failed used to survive the local delete; "Retry all"
 * revived it and the next drain posted the deleted item back to the cloud.
 *
 * Real SQLite from the shipped migrations, the real delete path and a signed-in
 * account; the sync server is a local HTTP server that keeps the items it is
 * sent and answers as routes/work-items.ts does.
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
const { repos, workItems } = await import('@main/db/schema-work-items');
const { signInTestAccount } = await import('@main/core/account/_testing/test-account');
const { syncQueueService } = await import('./sync-queue-service');
const { deleteWorkItem } = await import('./work-item-crud');

const ITEM = '66666666-6666-4666-8666-666666666666';
const KEPT = '77777777-7777-4777-8777-777777777777';

/** The status every write is refused with, null while the cloud is up. */
let outage: number | null = null;
/** Runs once, after the server stored a create and before it answers. */
let beforeCreateAnswer: (() => Promise<void>) | null = null;
const cloud = new Set<string>();
let requests: string[] = [];
let server: Server;
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

function startSyncServer(): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        const reply = (status: number, body?: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(body === undefined ? undefined : JSON.stringify(body));
        };
        if (req.url === '/auth/sync-profile') return reply(200, { org_id: 'org-delete' });
        if (req.url === '/work-items' && req.method === 'GET') {
          return reply(
            200,
            [...cloud].map((id) => ({
              id,
              repo_name: null,
              branch_name: null,
              general_access: 'invited',
            }))
          );
        }
        requests.push(`${req.method} ${req.url}`);
        if (outage !== null) return reply(outage, { error: 'outage' });
        if (req.url === '/work-items' && req.method === 'POST') {
          const { id } = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { id: string };
          cloud.add(id);
          const hook = beforeCreateAnswer;
          beforeCreateAnswer = null;
          await hook?.();
          return reply(201, { id, version_number: 1 });
        }
        const id = req.url?.replace('/work-items/', '') ?? '';
        if (req.method === 'DELETE') {
          return cloud.delete(id) ? reply(204) : reply(404, { error: 'Work item not found' });
        }
        return reply(500, { error: `unexpected ${req.method} ${req.url}` });
      })();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function queue(entityId = ITEM) {
  return db
    .select({ operation: syncQueue.operation, status: syncQueue.status })
    .from(syncQueue)
    .where(eq(syncQueue.entityId, entityId))
    .orderBy(asc(syncQueue.id))
    .all();
}

const creates = () => requests.filter((r) => r === 'POST /work-items');
const deletes = () => requests.filter((r) => r === `DELETE /work-items/${ITEM}`);

function enqueueCreate(id: string): void {
  syncQueueService.enqueueCreate({
    id,
    name: 'Item',
    status: 'active',
    general_access: 'invited',
    general_role: 'view',
  });
}

/** `times` drain cycles, each past the backoff of the one before. */
async function drain(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    db.update(syncQueue).set({ lastAttemptedAt: null }).run();
    await syncQueueService.processQueue();
  }
}

/** Every write refused until the queued row has failed out. */
async function failQueued(): Promise<void> {
  outage = 503;
  await drain(5);
  outage = null;
}

/** What an older build could leave behind: a row whose work item is gone. */
function insertLeftover(operation: string, status: string, entityId = ITEM): void {
  db.insert(syncQueue)
    .values({ entityType: 'work_item', operation, entityId, payload: '{}', status, retryCount: 5 })
    .run();
}

beforeAll(async () => {
  await signInTestAccount({ username: 'deleter', email: 'deleter@example.com' });
  process.env.CHORD_CLOUD_API_URL = await startSyncServer();
  await db.insert(repos).values({ id: 'r-del', alias: 'repo', path: '/tmp/chord-gone-repo' });
});

beforeEach(async () => {
  outage = null;
  beforeCreateAnswer = null;
  cloud.clear();
  requests = [];
  db.delete(syncQueue).run();
  db.delete(workItems).run();
  await db.insert(workItems).values(
    [ITEM, KEPT].map((id) => ({
      id,
      name: 'Item',
      repoId: 'r-del',
      repoPath: '/tmp/chord-gone-repo',
    }))
  );
});

afterEach(() => {
  // enqueue* kicks a timed drain; every test drains explicitly instead.
  syncQueueService.dispose();
});

afterAll(async () => {
  if (originalApiUrl === undefined) delete process.env.CHORD_CLOUD_API_URL;
  else process.env.CHORD_CLOUD_API_URL = originalApiUrl;
  await new Promise((resolve) => server.close(resolve));
});

describe('deleting a work item whose cloud writes failed', () => {
  it('leaves no create for "Retry all" to send', async () => {
    enqueueCreate(ITEM);
    await failQueued();
    expect(queue()).toEqual([{ operation: 'create', status: 'failed' }]);

    await deleteWorkItem(ITEM);
    await drain();
    requests = [];
    syncQueueService.retryAllFailed();
    await drain();

    expect(queue()).toEqual([]);
    expect(creates()).toEqual([]);
    expect(cloud.has(ITEM)).toBe(false);
  });

  it('deletes the item a gateway error hid: the create was stored, its answer was not', async () => {
    enqueueCreate(ITEM);
    outage = 504;
    await drain(5);
    outage = null;
    cloud.add(ITEM);

    await deleteWorkItem(ITEM);
    await drain();

    expect(cloud.has(ITEM)).toBe(false);
  });

  it('leaves no failed update either', async () => {
    enqueueCreate(ITEM);
    await drain();
    syncQueueService.enqueueUpdate(ITEM, { name: 'Renamed' });
    await failQueued();
    expect(queue()).toEqual([{ operation: 'update', status: 'failed' }]);

    await deleteWorkItem(ITEM);

    expect(queue()).toEqual([{ operation: 'delete', status: 'pending' }]);
    await drain();
    expect(cloud.has(ITEM)).toBe(false);
  });
});

describe('whether the cloud is asked to delete', () => {
  it('is, when the item is deleted while its create is in flight', async () => {
    enqueueCreate(ITEM);
    beforeCreateAnswer = async () => {
      await deleteWorkItem(ITEM);
    };
    await drain(2);

    expect(creates()).toHaveLength(1);
    expect(cloud.has(ITEM)).toBe(false);
    expect(queue()).toEqual([]);
  });

  it('is, when a second create was queued while the first is in flight', async () => {
    enqueueCreate(ITEM);
    beforeCreateAnswer = async () => {
      enqueueCreate(ITEM);
      await deleteWorkItem(ITEM);
    };
    await drain(2);

    expect(creates()).toHaveLength(1);
    expect(cloud.has(ITEM)).toBe(false);
    expect(queue()).toEqual([]);
  });

  it('is not, when no drain ever tried its create', async () => {
    enqueueCreate(ITEM);
    await deleteWorkItem(ITEM);

    expect(queue()).toEqual([]);
    await drain();
    expect(requests).toEqual([]);
  });

  it('is not, when an edit waits behind a create no drain tried', async () => {
    enqueueCreate(ITEM);
    syncQueueService.enqueueUpdate(ITEM, { name: 'Renamed' });
    await deleteWorkItem(ITEM);

    expect(queue()).toEqual([]);
    await drain();
    expect(requests).toEqual([]);
  });

  it('is, when a create is queued again for an item the cloud already has', async () => {
    enqueueCreate(ITEM);
    await drain();
    enqueueCreate(ITEM);
    await deleteWorkItem(ITEM);
    await drain();

    expect(cloud.has(ITEM)).toBe(false);
    expect(queue()).toEqual([]);
  });
});

describe('"Retry all"', () => {
  it('sends a delete that had failed, though its item is gone here', async () => {
    enqueueCreate(ITEM);
    await drain();
    await deleteWorkItem(ITEM);
    await failQueued();
    expect(queue()).toEqual([{ operation: 'delete', status: 'failed' }]);

    expect(syncQueueService.retryAllFailed()).toBe(1);
    await drain();

    expect(deletes().length).toBeGreaterThan(5);
    expect(cloud.has(ITEM)).toBe(false);
    expect(queue()).toEqual([]);
  });

  it('throws and revives nothing when a failed create has no work item here', async () => {
    insertLeftover('create', 'failed', KEPT);
    db.delete(workItems).where(eq(workItems.id, ITEM)).run();
    insertLeftover('create', 'failed');

    expect(() => syncQueueService.retryAllFailed()).toThrow(ITEM);

    expect(queue()).toEqual([{ operation: 'create', status: 'failed' }]);
    expect(queue(KEPT)).toEqual([{ operation: 'create', status: 'failed' }]);
  });
});

describe('a create queued for an item already deleted', () => {
  it('is not queued by a reconcile the delete ran into', async () => {
    // The reconcile has read its local items once it asks for their settings:
    // the delete lands between that read and the enqueue.
    const { appSettingsService } = await import('@main/core/settings/settings-service');
    const read = appSettingsService.get.bind(appSettingsService);
    const spy = vi.spyOn(appSettingsService, 'get').mockImplementation(async (key) => {
      const value = await read(key);
      if (key === 'sharing') await deleteWorkItem(ITEM);
      return value as never;
    });
    await syncQueueService.reconcileLocalWorkItems();
    spy.mockRestore();
    await drain(2);

    expect(cloud).toEqual(new Set([KEPT]));
    expect(queue()).toEqual([]);
  });

  it('is dropped at startup when an older build left it, its delete kept', async () => {
    outage = 503;
    db.delete(workItems).where(eq(workItems.id, ITEM)).run();
    insertLeftover('create', 'failed');
    insertLeftover('update', 'failed');
    insertLeftover('create', 'pending');
    insertLeftover('delete', 'pending');
    insertLeftover('create', 'failed', KEPT);

    syncQueueService.initialize();

    expect(queue()).toEqual([{ operation: 'delete', status: 'pending' }]);
    expect(queue(KEPT)).toEqual([{ operation: 'create', status: 'failed' }]);
    // Let this launch's drain finish before the server closes.
    await vi.waitFor(() => expect(queue()).toEqual([{ operation: 'delete', status: 'failed' }]));
  });
});
