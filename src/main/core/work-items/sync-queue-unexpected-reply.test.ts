import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What a drain does when a send throws instead of answering a status
 * (devstation-tv8n.34):
 *
 * - a 2xx whose body is not a work item row: that row is failed and shown, and
 *   the rows behind it are sent in the same cycle;
 * - no reply (refused, dropped, timed out) or never sent (signed out): the row
 *   keeps its retries and the cycle stops;
 * - anything else: one retry spent, the rows behind it are sent, failed in the end.
 *
 * Real SQLite from the shipped migrations, the real account path, and a local
 * HTTP server on a real socket.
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
const { chordAccountService } = await import('@main/core/account/services/chord-account-service');
const { processSyncRow } = await import('./sync-queue-process-row');
const { syncQueueService } = await import('./sync-queue-service');

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';

type Reply = (res: ServerResponse) => void | Promise<void>;
const json =
  (status: number, body: unknown): Reply =>
  (res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
const created = json(201, { id: 'any', version_number: 1 });

/** The answer for a work item's create or update, by its id; `created` when unset. */
let replies = new Map<string, Reply>();
let sent: string[] = [];
let server: Server;
let baseUrl = '';
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

function startSyncServer(): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/auth/sync-profile') return json(200, { org_id: 'org-reply' })(res);
      const id =
        req.method === 'POST'
          ? (JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { id: string }).id
          : req.url!.split('/').pop()!;
      sent.push(`${req.method} ${id}`);
      return (replies.get(id) ?? created)(res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function enqueueCreate(id: string): void {
  syncQueueService.enqueueCreate({
    id,
    name: id,
    status: 'active',
    general_access: 'invited',
    general_role: 'view',
  });
}

function queueRow(entityId: string) {
  return db.select().from(syncQueue).where(eq(syncQueue.entityId, entityId)).get();
}

function localWorkItem(id: string) {
  return db.select().from(workItems).where(eq(workItems.id, id)).get();
}

const UNTOUCHED = { status: 'pending', retryCount: 0, lastAttemptedAt: null, errorMessage: null };
/** Claimed, then put off: on record as attempted, for the server may have acted, with no backoff. */
const PUT_OFF = { ...UNTOUCHED, lastAttemptedAt: 0 };

beforeAll(async () => {
  await signInTestAccount({ username: 'reply', email: 'reply@example.com' });
  baseUrl = await startSyncServer();
  await db.insert(repos).values({ id: 'r-reply', alias: 'repo', path: '/tmp/reply' });
  await db
    .insert(workItems)
    .values([A, B].map((id) => ({ id, name: id, repoId: 'r-reply', repoPath: '/tmp/reply' })));
});

beforeEach(() => {
  process.env.CHORD_CLOUD_API_URL = baseUrl;
  replies = new Map();
  sent = [];
  db.delete(syncQueue).run();
  db.update(workItems).set({ cloudId: null, syncedAt: null, cloudVersion: 3 }).run();
});

afterEach(() => {
  // enqueue* kicks a timed drain; every test drains explicitly instead.
  syncQueueService.dispose();
});

afterAll(async () => {
  if (originalApiUrl === undefined) delete process.env.CHORD_CLOUD_API_URL;
  else process.env.CHORD_CLOUD_API_URL = originalApiUrl;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe('a 2xx reply that is not a work item row', () => {
  it('fails a create answered 201 null and delivers the next create in the same cycle', async () => {
    replies.set(A, json(201, null));
    enqueueCreate(A);
    enqueueCreate(B);
    await syncQueueService.processQueue();

    expect(sent).toEqual([`POST ${A}`, `POST ${B}`]);
    expect(queueRow(A)).toMatchObject({ status: 'failed', retryCount: 1 });
    expect(queueRow(A)?.lastAttemptedAt).toBeGreaterThan(0);
    expect(queueRow(A)?.errorMessage).toMatch(/HTTP 201.*expected object, received null/s);
    expect(syncQueueService.getFailedOperations().map((row) => row.entityId)).toEqual([A]);
    expect(localWorkItem(A)?.cloudId).toBeNull();
    expect(queueRow(B)).toBeUndefined();
    expect(localWorkItem(B)?.cloudId).toBe(B);
  });

  it.each([
    ['no version_number', { id: A }],
    ['a version_number that is not a number', { id: A, version_number: '4' }],
    ['a fractional version_number', { id: A, version_number: 4.5 }],
  ])('fails an update answered 200 with %s, keeping the known version', async (_, body) => {
    replies.set(A, json(200, body));
    syncQueueService.enqueueUpdate(A, { name: 'Renamed' });
    enqueueCreate(B);
    await syncQueueService.processQueue();

    expect(sent).toEqual([`PATCH ${A}`, `POST ${B}`]);
    expect(queueRow(A)).toMatchObject({ status: 'failed', retryCount: 1 });
    expect(queueRow(A)?.errorMessage).toMatch(/HTTP 200.*version_number/s);
    expect(localWorkItem(A)?.cloudVersion).toBe(3);
    expect(queueRow(B)).toBeUndefined();
  });

  it('leaves nothing of an update answered so while a newer one is queued', async () => {
    replies.set(A, (res) => {
      syncQueueService.enqueueUpdate(A, { name: 'Newer' });
      return json(200, { id: A })(res);
    });
    syncQueueService.enqueueUpdate(A, { name: 'Older' });
    await syncQueueService.processQueue();

    expect(queueRow(A)).toMatchObject({ status: 'pending', payload: '{"name":"Newer"}' });
    expect(syncQueueService.getFailedOperations()).toEqual([]);
  });

  it('fails a create answered 201 with a body that is not JSON, naming the 201', async () => {
    replies.set(A, (res) => {
      res.writeHead(201, { 'Content-Type': 'text/plain' });
      res.end('Created');
    });
    enqueueCreate(A);
    enqueueCreate(B);
    await syncQueueService.processQueue();

    expect(queueRow(A)).toMatchObject({ status: 'failed', retryCount: 1 });
    expect(queueRow(A)?.errorMessage).toMatch(/HTTP 201.*not JSON/s);
    expect(queueRow(B)).toBeUndefined();
  });
});

describe('a send that got no reply', () => {
  it('keeps the row and stops the cycle when the connection is refused', async () => {
    enqueueCreate(A);
    enqueueCreate(B);
    // The first drain resolves and keeps the org, so the second one reaches the send.
    replies.set(A, json(500, {}));
    replies.set(B, json(500, {}));
    await syncQueueService.processQueue();
    db.update(syncQueue).set(UNTOUCHED).run();

    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    process.env.CHORD_CLOUD_API_URL = `http://127.0.0.1:${port}`;
    await syncQueueService.processQueue();

    expect(queueRow(A)).toMatchObject(PUT_OFF);
    expect(queueRow(B)).toMatchObject(UNTOUCHED);
  });

  it.each<[string, Reply]>([
    ['before the reply', (res) => void res.destroy()],
    [
      'halfway through a 201 body',
      (res) => {
        res.writeHead(201, { 'Content-Type': 'application/json', 'Content-Length': '500' });
        res.write('{"id":', () => res.destroy());
      },
    ],
  ])('keeps the row and stops the cycle when the connection drops %s', async (_, drop) => {
    replies.set(A, drop);
    enqueueCreate(A);
    enqueueCreate(B);
    await syncQueueService.processQueue();

    expect(sent).toEqual([`POST ${A}`]);
    expect(queueRow(A)).toMatchObject(PUT_OFF);
    expect(queueRow(B)).toMatchObject(UNTOUCHED);
  });

  it('keeps the row and stops the cycle when the request times out', async () => {
    replies.set(A, () => {});
    enqueueCreate(A);
    const outcome = await processSyncRow(queueRow(A)!, async () => {
      await fetch(`${baseUrl}/work-items/${A}`, {
        method: 'PATCH',
        signal: AbortSignal.timeout(50),
      });
      return { ok: true };
    });

    expect(sent).toEqual([`PATCH ${A}`]);
    expect(outcome).toEqual({ proceed: false, delivered: false });
    expect(queueRow(A)).toMatchObject(PUT_OFF);
  });
});

describe('a send that throws for a reason nobody classified', () => {
  const broken = () => Promise.reject(new TypeError("reading 'x' of undefined"));

  it('spends one retry and lets the rows behind it go', async () => {
    enqueueCreate(A);
    const outcome = await processSyncRow(queueRow(A)!, broken);

    expect(outcome).toEqual({ proceed: true, delivered: false });
    expect(queueRow(A)).toMatchObject({ status: 'pending', retryCount: 1 });
    expect(queueRow(A)?.lastAttemptedAt).toBeGreaterThan(0);
    expect(queueRow(A)?.errorMessage).toContain("reading 'x' of undefined");
  });

  it('fails the row on the fifth attempt, so it is shown', async () => {
    enqueueCreate(A);
    for (let attempt = 1; attempt <= 4; attempt++) await processSyncRow(queueRow(A)!, broken);
    expect(queueRow(A)).toMatchObject({ status: 'pending', retryCount: 4 });

    await processSyncRow(queueRow(A)!, broken);
    expect(queueRow(A)).toMatchObject({ status: 'failed', retryCount: 5 });
    expect(syncQueueService.getFailedOperations()).toHaveLength(1);
  });
});

// Last: the account service loads its credentials once, so the suite stays signed out after this.
describe('a sign-out in the middle of a cycle', () => {
  it('keeps the row that was not sent, its retries unspent', async () => {
    replies.set(A, async (res) => {
      await chordAccountService.signOut();
      await created(res);
    });
    enqueueCreate(A);
    enqueueCreate(B);
    await syncQueueService.processQueue();

    expect(sent).toEqual([`POST ${A}`]);
    expect(queueRow(A)).toBeUndefined();
    expect(queueRow(B)).toMatchObject(PUT_OFF);
  });
});
