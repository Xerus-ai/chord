import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { asc, eq, isNotNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A deleted work item does not stay behind in the cloud, or come back to it,
 * when the queue's record of its create was reset (devstation-tv8n.28, review
 * round 1): "Retry all", a lost response and a quit mid-send each put a create
 * the server may have stored back to pending, where it read as never sent, and
 * the delete then sent nothing.
 *
 * Real SQLite from the shipped migrations, the real delete path and a signed-in
 * account; the sync server is a local HTTP server that keeps what it is sent.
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
const { serverTraffic } = await import('@main/core/app/server-traffic');
const { signInTestAccount } = await import('@main/core/account/_testing/test-account');
const { chordAccountService } = await import('@main/core/account/services/chord-account-service');
const { syncQueueService } = await import('./sync-queue-service');
const { markWorkItemOwnedByAnotherAccount } = await import('./work-item-account-ownership');
const { deleteWorkItem } = await import('./work-item-crud');

const ITEM = '88888888-8888-4888-8888-888888888888';

/** What becomes of the answer to a create the server has stored. */
let createAnswer: 'sent' | 'gateway_timeout' | 'lost' = 'sent';
const cloud = new Set<string>();
let requests: string[] = [];
let server: Server;
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

function startSyncServer(): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const reply = (status: number, body?: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(body === undefined ? undefined : JSON.stringify(body));
      };
      if (req.url === '/auth/sync-profile') return reply(200, { org_id: 'org-traces' });
      requests.push(`${req.method} ${req.url}`);
      if (req.url === '/work-items' && req.method === 'POST') {
        const { id } = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { id: string };
        cloud.add(id);
        if (createAnswer === 'lost') return res.destroy();
        if (createAnswer === 'gateway_timeout') return reply(504, { error: 'gateway timeout' });
        return reply(201, { id, version_number: 1 });
      }
      if (req.method === 'DELETE') {
        const id = req.url?.replace('/work-items/', '') ?? '';
        return cloud.delete(id) ? reply(204) : reply(404, { error: 'Work item not found' });
      }
      return reply(500, { error: `unexpected ${req.method} ${req.url}` });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function queue() {
  return db
    .select({ operation: syncQueue.operation, status: syncQueue.status })
    .from(syncQueue)
    .where(eq(syncQueue.entityId, ITEM))
    .orderBy(asc(syncQueue.id))
    .all();
}

const creates = () => requests.filter((r) => r === 'POST /work-items');

function enqueueCreate(): void {
  syncQueueService.enqueueCreate({
    id: ITEM,
    name: 'Item',
    status: 'active',
    general_access: 'invited',
    general_role: 'view',
  });
}

/** `times` drain cycles, each long after the attempts before it. */
async function drain(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    db.update(syncQueue)
      .set({ lastAttemptedAt: 1 })
      .where(isNotNull(syncQueue.lastAttemptedAt))
      .run();
    await syncQueueService.processQueue();
  }
}

/** A queued row as a drain's claim marks it, whatever became of it since. */
function insertLeftover(operation: string, status: string): void {
  db.insert(syncQueue)
    .values({
      entityType: 'work_item',
      operation,
      entityId: ITEM,
      payload: '{}',
      status,
      lastAttemptedAt: 0,
    })
    .run();
}

beforeAll(async () => {
  await signInTestAccount({ username: 'traces', email: 'traces@example.com' });
  // Whose item it is, is judged by the account the last read of the session found.
  await chordAccountService.getSession();
  process.env.CHORD_CLOUD_API_URL = await startSyncServer();
  await db.insert(repos).values({ id: 'r-traces', alias: 'repo', path: '/tmp/chord-gone-repo' });
});

beforeEach(async () => {
  createAnswer = 'sent';
  cloud.clear();
  requests = [];
  db.delete(syncQueue).run();
  db.delete(workItems).run();
  await db
    .insert(workItems)
    .values({ id: ITEM, name: 'Item', repoId: 'r-traces', repoPath: '/tmp/chord-gone-repo' });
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

describe('deleting an item the cloud stored without this machine knowing', () => {
  it('deletes it there after "Retry all" put its failed create back to pending', async () => {
    createAnswer = 'gateway_timeout';
    enqueueCreate();
    await drain(5);
    expect(queue()).toEqual([{ operation: 'create', status: 'failed' }]);

    syncQueueService.retryAllFailed();
    await deleteWorkItem(ITEM);
    await drain();

    expect(creates()).toHaveLength(5);
    expect(cloud.has(ITEM)).toBe(false);
    expect(queue()).toEqual([]);
  });

  it('deletes it there after a new create revived the failed one', async () => {
    createAnswer = 'gateway_timeout';
    enqueueCreate();
    await drain(5);

    enqueueCreate();
    expect(queue()).toEqual([{ operation: 'create', status: 'pending' }]);
    await deleteWorkItem(ITEM);
    await drain();

    expect(cloud.has(ITEM)).toBe(false);
    expect(queue()).toEqual([]);
  });

  it('deletes it there after the answer to its create was lost', async () => {
    createAnswer = 'lost';
    enqueueCreate();
    await drain();
    expect(cloud.has(ITEM)).toBe(true);
    expect(queue()).toEqual([{ operation: 'create', status: 'pending' }]);

    await deleteWorkItem(ITEM);
    await drain();

    expect(cloud.has(ITEM)).toBe(false);
    expect(queue()).toEqual([]);
  });

  it('deletes it there after the app quit while its create was being sent', async () => {
    cloud.add(ITEM);
    insertLeftover('create', 'processing');
    syncQueueService.initialize();
    await deleteWorkItem(ITEM);
    syncQueueService.dispose();

    await vi.waitFor(async () => {
      await drain();
      expect(queue()).toEqual([]);
    });
    expect(cloud.has(ITEM)).toBe(false);
  });

  it('deletes it there when it is deleted before the launch after that quit sends anything', async () => {
    cloud.add(ITEM);
    insertLeftover('create', 'processing');
    // As at boot: nothing is sent until the version check answers.
    serverTraffic.hold();
    try {
      syncQueueService.initialize();
      await deleteWorkItem(ITEM);
      expect(queue()).toEqual([{ operation: 'delete', status: 'pending' }]);
    } finally {
      syncQueueService.dispose();
      serverTraffic.apply({ state: 'supported', current: '1.0.0', minimum: null });
    }

    await drain();
    expect(requests).toEqual([`DELETE /work-items/${ITEM}`]);
    expect(cloud.has(ITEM)).toBe(false);
  });
});

describe('deleting an item the queue holds no create for', () => {
  it.each([
    ['nothing at all', () => {}],
    ['an update never sent', () => syncQueueService.enqueueUpdate(ITEM, { name: 'Renamed' })],
  ])('deletes it in the cloud when the queue holds %s', async (_, enqueue) => {
    cloud.add(ITEM);
    enqueue();

    await deleteWorkItem(ITEM);
    await drain();

    expect(requests).toEqual([`DELETE /work-items/${ITEM}`]);
    expect(cloud.has(ITEM)).toBe(false);
  });
});

describe('a create the retry put back to pending', () => {
  it('is sent by the next drain, with no backoff', async () => {
    createAnswer = 'gateway_timeout';
    enqueueCreate();
    await drain(5);
    createAnswer = 'sent';

    syncQueueService.retryAllFailed();
    await syncQueueService.processQueue();

    expect(creates()).toHaveLength(6);
    expect(queue()).toEqual([]);
  });
});

describe("deleting another account's item", () => {
  it('drops what was queued for it and sends nothing', async () => {
    enqueueCreate();
    syncQueueService.enqueueGitState(ITEM, { branch: 'main' } as never);
    insertLeftover('update', 'failed');
    db.update(workItems).set({ ownerAccountId: 'user-someone-else' }).run();

    await deleteWorkItem(ITEM);

    expect(queue()).toEqual([]);
    expect(syncQueueService.retryAllFailed()).toBe(0);
    await drain();
    expect(requests).toEqual([]);
  });

  it('sends nothing when two deletes of it overlap', async () => {
    db.update(workItems).set({ ownerAccountId: 'user-someone-else' }).run();
    cloud.add(ITEM);

    await Promise.all([deleteWorkItem(ITEM), deleteWorkItem(ITEM)]);

    expect(queue()).toEqual([]);
    await drain();
    expect(cloud.has(ITEM)).toBe(true);
  });
});

/**
 * Deletes the item and runs `change` once the delete has read the row and
 * before it removes it, as a drain does while the checkouts are taken down.
 */
async function deleteWhile(change: () => void): Promise<void> {
  const deletion = deleteWorkItem(ITEM);
  await Promise.resolve();
  await Promise.resolve();
  change();
  expect(db.select().from(workItems).all()).toHaveLength(1);
  await deletion;
}

describe('an item whose create is answered while it is being deleted', () => {
  it('is deleted in the cloud when the create was delivered and a stale listing queued another', async () => {
    cloud.add(ITEM);
    await deleteWhile(() => {
      db.update(workItems).set({ cloudId: ITEM, syncedAt: 1 }).run();
      enqueueCreate();
    });

    expect(queue()).toEqual([{ operation: 'delete', status: 'pending' }]);
    await drain();
    expect(cloud.has(ITEM)).toBe(false);
  });

  it("sends nothing when the answer was that it is another account's", async () => {
    await deleteWhile(() => markWorkItemOwnedByAnotherAccount(ITEM));

    expect(queue()).toEqual([]);
    await drain();
    expect(requests).toEqual([]);
  });
});

describe('startup with a create an older build left for a deleted item', () => {
  it('deletes the item in the cloud, where "Retry all" may have put it back', async () => {
    db.delete(workItems).run();
    cloud.add(ITEM);
    insertLeftover('create', 'failed');
    insertLeftover('create', 'pending');

    syncQueueService.initialize();

    expect(queue()).toEqual([{ operation: 'delete', status: 'pending' }]);
    await vi.waitFor(() => expect(queue()).toEqual([]));
    expect(creates()).toEqual([]);
    expect(cloud.has(ITEM)).toBe(false);
  });

  it.each([
    ['create', 'HTTP 504: {"error":"gateway timeout"}'],
    // An update left on its own keeps the item: the next case.
  ])('deletes it there when its %s failed with %s', async (operation, errorMessage) => {
    db.delete(workItems).run();
    cloud.add(ITEM);
    insertLeftover(operation, 'failed');
    db.update(syncQueue).set({ errorMessage }).run();

    syncQueueService.initialize();
    expect(queue()).toEqual([{ operation: 'delete', status: 'pending' }]);
    await vi.waitFor(() => expect(queue()).toEqual([]));
    expect(cloud.has(ITEM)).toBe(false);
  });

  it('leaves it there when only an update is left, which does not tell who deleted the item', async () => {
    db.delete(workItems).run();
    cloud.add(ITEM);
    insertLeftover('update', 'failed');
    db.update(syncQueue).set({ errorMessage: 'HTTP 409: {"error":"version conflict"}' }).run();

    syncQueueService.initialize();
    expect(queue()).toEqual([]);
    syncQueueService.dispose();

    await drain();
    expect(requests).toEqual([]);
    expect(cloud.has(ITEM)).toBe(true);
  });

  it("leaves the item in the cloud when the server had answered that it is another account's", async () => {
    db.delete(workItems).run();
    cloud.add(ITEM);
    insertLeftover('update', 'failed');
    db.insert(syncQueue)
      .values({
        entityType: 'work_item',
        operation: 'create',
        entityId: ITEM,
        payload: '{}',
        status: 'failed',
        retryCount: 5,
        errorMessage: 'HTTP 409: {"error":"Work item id already exists"}',
      })
      .run();

    syncQueueService.initialize();
    expect(queue()).toEqual([]);
    syncQueueService.dispose();

    await drain();
    expect(requests).toEqual([]);
    expect(cloud.has(ITEM)).toBe(true);
  });
});
