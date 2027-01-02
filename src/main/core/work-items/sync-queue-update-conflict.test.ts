import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A work-item update the server answers 409 (devstation-tv8n.35). The PATCH
 * states the version this device last saw; a 409 is retried once with the
 * version its body names. A PATCH without `expected_version` is applied by the
 * server unconditionally (routes/work-items.ts), so a 409 whose version cannot
 * be read (a proxy's page, a body without `current`) must fail the row: a
 * retry without a version would overwrite the other writer's change.
 *
 * Real SQLite from the shipped migrations; the account is signed in through
 * the real account path; the sync server is a local HTTP server.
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

const ITEM_ID = '66666666-6666-4666-8666-666666666666';
const KNOWN_VERSION = 3;

type Answer = (res: ServerResponse) => void;

const json =
  (status: number, body: unknown): Answer =>
  (res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
const conflictAt = (version: number): Answer =>
  json(409, { error: 'Version conflict', current: { id: ITEM_ID, version_number: version } });
const acceptedAs = (version: number): Answer => json(200, { id: ITEM_ID, version_number: version });
const proxyPage: Answer = (res) => {
  res.writeHead(409, { 'Content-Type': 'text/html' });
  res.end('<html><body>409 Conflict</body></html>');
};
const cutOffInsideTheBody: Answer = (res) => {
  res.writeHead(409, { 'Content-Type': 'application/json', 'Content-Length': '500' });
  res.write('{"error":"Version conflict","current":{', () => res.destroy());
};

/** One answer per PATCH, in order; a PATCH beyond them is accepted, as the server would. */
let answers: Answer[] = [];
let patches: Record<string, unknown>[] = [];
let server: Server;
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

function startSyncServer(): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/auth/sync-profile') return json(200, { org_id: 'org-conflict' })(res);
      if (req.url === `/work-items/${ITEM_ID}` && req.method === 'PATCH') {
        patches.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
        return (answers.shift() ?? acceptedAs(100))(res);
      }
      return json(500, { error: `unexpected ${req.method} ${req.url}` })(res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

async function sendRename(...serverAnswers: Answer[]): Promise<void> {
  answers = serverAnswers;
  syncQueueService.enqueueUpdate(ITEM_ID, { name: 'local edit' });
  await syncQueueService.processQueue();
}

function queueRows() {
  return db.select().from(syncQueue).where(eq(syncQueue.entityId, ITEM_ID)).all();
}

function knownVersion(): number | null | undefined {
  return db.select().from(workItems).where(eq(workItems.id, ITEM_ID)).get()?.cloudVersion;
}

beforeAll(async () => {
  await signInTestAccount({ username: 'conflict', email: 'conflict@example.com' });
  process.env.CHORD_CLOUD_API_URL = await startSyncServer();
  await db.insert(repos).values({ id: 'r-conflict', alias: 'repo', path: '/tmp/conflict' });
  await db.insert(workItems).values({
    id: ITEM_ID,
    name: 'Shared item',
    repoId: 'r-conflict',
    repoPath: '/tmp/conflict',
    cloudId: ITEM_ID,
    syncedAt: 1,
  });
});

beforeEach(() => {
  patches = [];
  db.delete(syncQueue).run();
  db.update(workItems).set({ cloudVersion: KNOWN_VERSION }).run();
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

describe('a 409 whose version cannot be read', () => {
  it.each<[string, Answer]>([
    ['a proxy page', proxyPage],
    ['an empty body', (res) => res.writeHead(409).end()],
    ['JSON without current', json(409, { error: 'Conflict' })],
    ['a version that is not a number', json(409, { current: { version_number: '5' } })],
  ])('fails the row after one PATCH, never an unversioned one: %s', async (_name, answer) => {
    await sendRename(answer);

    expect(patches).toEqual([{ name: 'local edit', expected_version: KNOWN_VERSION }]);
    expect(queueRows()).toMatchObject([{ status: 'failed', retryCount: 1 }]);
    expect(queueRows()[0]?.errorMessage).toContain('unreadable');
    expect(knownVersion()).toBe(KNOWN_VERSION);
  });

  it('fails the row when it answers the retry', async () => {
    await sendRename(conflictAt(5), proxyPage);

    expect(patches.map((p) => p.expected_version)).toEqual([KNOWN_VERSION, 5]);
    expect(queueRows()).toMatchObject([{ status: 'failed', retryCount: 1 }]);
    expect(queueRows()[0]?.errorMessage).toContain('unreadable');
  });

  it('keeps the version check when the user retries the failed row', async () => {
    await sendRename(proxyPage, acceptedAs(4));
    syncQueueService.retryAllFailed();
    await syncQueueService.processQueue();

    expect(patches.map((p) => p.expected_version)).toEqual([KNOWN_VERSION, KNOWN_VERSION]);
    expect(queueRows()).toEqual([]);
    expect(knownVersion()).toBe(4);
  });
});

describe('a 409 that names the current version', () => {
  it('is retried once with that version, and delivered', async () => {
    await sendRename(conflictAt(5), acceptedAs(6));

    expect(patches).toEqual([
      { name: 'local edit', expected_version: KNOWN_VERSION },
      { name: 'local edit', expected_version: 5 },
    ]);
    expect(queueRows()).toEqual([]);
    expect(knownVersion()).toBe(6);
  });

  it('fails the row when the retry conflicts too', async () => {
    await sendRename(conflictAt(5), conflictAt(7));

    expect(patches.map((p) => p.expected_version)).toEqual([KNOWN_VERSION, 5]);
    expect(queueRows()).toMatchObject([{ status: 'failed', retryCount: 1 }]);
    expect(queueRows()[0]?.errorMessage).toContain('twice in a row');
  });

  it('leaves nothing of an edit that conflicts twice while a newer one is queued', async () => {
    await sendRename((res) => {
      syncQueueService.enqueueUpdate(ITEM_ID, { name: 'newer edit' });
      conflictAt(5)(res);
    }, conflictAt(7));

    expect(queueRows()).toMatchObject([{ status: 'pending', payload: '{"name":"newer edit"}' }]);
  });
});

it('a connection lost inside the 409 body leaves the row to be sent again, with its version', async () => {
  await sendRename(cutOffInsideTheBody);

  expect(patches).toEqual([{ name: 'local edit', expected_version: KNOWN_VERSION }]);
  expect(queueRows()).toMatchObject([{ status: 'pending', retryCount: 0 }]);
});
