import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A row whose request never gets a reply, cycle after cycle (devstation-8ou1).
 * It is put back first in line, so the bug is that nothing behind it is ever
 * sent and nothing is shown as failed, though the server answers everyone else.
 * While the server answers nobody, waiting is right: no row may lose its retries
 * to an outage.
 *
 * Real SQLite from the shipped migrations, the real account path, and a local
 * HTTP server that drops the connection for one work item.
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

const STUCK = 'aaaaaaaa-1111-4111-8111-111111111111';
const NEXT = 'bbbbbbbb-2222-4222-8222-222222222222';

let server: Server;
let healthy = true;
/** Runs while a request for STUCK waits; a true answer replies to it instead of dropping it. */
let onStuck: () => boolean = () => false;
/** The names sent for STUCK, in the order the server got them. */
let names: (string | undefined)[] = [];
let sent: string[] = [];
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

beforeAll(async () => {
  await signInTestAccount({ username: 'no-reply', email: 'no-reply@example.com' });
  await db.insert(repos).values({ id: 'r-no-reply', alias: 'repo', path: '/tmp/no-reply' });
  await db.insert(workItems).values(
    [STUCK, NEXT].map((id) => ({
      id,
      name: id,
      repoId: 'r-no-reply',
      repoPath: '/tmp/no-reply',
    }))
  );
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/health') {
        if (!healthy) return res.destroy();
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
      }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/auth/sync-profile') return res.end('{"org_id":"org-no-reply"}');
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
        id?: string;
        name?: string;
      };
      const id = body.id ?? req.url!.split('/').pop()!;
      sent.push(id);
      if (id === STUCK) {
        names.push(body.name);
        if (!onStuck()) return res.destroy();
      }
      return res
        .writeHead(req.method === 'POST' ? 201 : 200)
        .end(JSON.stringify({ id, version_number: 1 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.CHORD_CLOUD_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  healthy = true;
  onStuck = () => false;
  names = [];
  sent = [];
  db.delete(syncQueue).run();
  enqueueCreate(STUCK);
  enqueueCreate(NEXT);
});

// enqueue* kicks a timed drain; every test drains explicitly instead.
afterEach(() => syncQueueService.dispose());

afterAll(async () => {
  if (originalApiUrl === undefined) delete process.env.CHORD_CLOUD_API_URL;
  else process.env.CHORD_CLOUD_API_URL = originalApiUrl;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function enqueueCreate(id: string): void {
  syncQueueService.enqueueCreate({
    id,
    name: id,
    status: 'active',
    general_access: 'invited',
    general_role: 'view',
  });
}

function row(entityId: string) {
  return db.select().from(syncQueue).where(eq(syncQueue.entityId, entityId)).get();
}

describe('a row that gets no reply cycle after cycle', () => {
  it('lets the rows behind it go once the server turns out to answer', async () => {
    await syncQueueService.processQueue();
    expect(sent).toEqual([STUCK]);
    expect(row(STUCK)).toMatchObject({ status: 'pending', retryCount: 0 });

    await syncQueueService.processQueue();
    expect(sent).toEqual([STUCK, STUCK, NEXT]);
    expect(row(STUCK)).toMatchObject({ status: 'pending', retryCount: 1 });
    expect(row(STUCK)?.errorMessage).toContain('fetch failed');
    expect(row(NEXT)).toBeUndefined();
  });

  it('is shown as failed in the end', async () => {
    await syncQueueService.processQueue();
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(syncQueueService.getFailedOperations()).toEqual([]);
      await syncQueueService.processQueue();
      // Past its backoff, which would take minutes.
      db.update(syncQueue).set({ lastAttemptedAt: 1 }).run();
    }
    expect(syncQueueService.getFailedOperations().map((failed) => failed.entityId)).toEqual([
      STUCK,
    ]);
  });

  it('keeps waiting, its retries unspent, while the server answers nobody', async () => {
    healthy = false;
    for (let cycle = 1; cycle <= 3; cycle++) await syncQueueService.processQueue();

    expect(sent).toEqual([STUCK, STUCK, STUCK]);
    expect(row(STUCK)).toMatchObject({ status: 'pending', retryCount: 0, errorMessage: null });
    expect(row(NEXT)).toMatchObject({ status: 'pending', retryCount: 0, lastAttemptedAt: null });
  });

  // Backed off, it would be sent after the newer change, and the older name would win in the cloud.
  it('is still sent before a newer change to the same item', async () => {
    db.delete(syncQueue).run();
    syncQueueService.enqueueUpdate(STUCK, { name: 'older' });
    // Delivered in the same cycle, which then looks for more to send.
    enqueueCreate(NEXT);
    await syncQueueService.processQueue();
    onStuck = () => {
      syncQueueService.enqueueUpdate(STUCK, { name: 'newer' });
      return false;
    };
    await syncQueueService.processQueue();
    expect(names).toEqual(['older', 'older']);
    expect(row(NEXT)).toBeUndefined();

    onStuck = () => true;
    db.update(syncQueue).set({ lastAttemptedAt: 1 }).where(eq(syncQueue.retryCount, 1)).run();
    await syncQueueService.processQueue();
    await syncQueueService.processQueue();
    expect(names).toEqual(['older', 'older', 'older', 'newer']);
    expect(row(STUCK)).toBeUndefined();
  });
});
