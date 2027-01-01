import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Faults fetch reports with the words of a lost connection, though the server
 * answered (devstation-tv8n.34): only the error's cause tells them apart. Taken
 * for a lost connection they send the row back unattempted, first in line
 * again, and nothing behind it is ever sent.
 *
 * Real SQLite from the shipped migrations; every fault comes from a real
 * request to a local HTTP server.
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
const { cloudApiBase } = await import('./cloud-work-items-client');
const { processSyncRow } = await import('./sync-queue-process-row');

let server: Server;
let baseUrl = '';
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/loop') {
      res.writeHead(302, { Location: '/loop' }).end();
      return;
    }
    // Plain text under the encoding the path names: no decoder can read it.
    res.writeHead(201, { 'Content-Encoding': req.url!.slice(1) }).end('not compressed');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  db.delete(syncQueue).run();
});

afterAll(async () => {
  if (originalApiUrl === undefined) delete process.env.CHORD_CLOUD_API_URL;
  else process.env.CHORD_CLOUD_API_URL = originalApiUrl;
  await new Promise((resolve) => server.close(resolve));
});

function queuedRow() {
  return db
    .insert(syncQueue)
    .values({ entityType: 'work_item', operation: 'delete', entityId: 'w-fault', payload: '{}' })
    .returning()
    .get();
}

describe('a reply the client received but cannot use', () => {
  it.each([
    ['a gzip body that is not gzip', '/gzip'],
    ['a brotli body that is not brotli', '/br'],
    ['a zstd body that is not zstd', '/zstd'],
    ['a redirect loop', '/loop'],
  ])('spends a retry on %s and lets the rows behind it go', async (_, path) => {
    const outcome = await processSyncRow(queuedRow(), async () => {
      await (await fetch(`${baseUrl}${path}`)).text();
      return { ok: true };
    });

    expect(outcome).toEqual({ proceed: true, delivered: false });
    expect(db.select().from(syncQueue).get()).toMatchObject({ status: 'pending', retryCount: 1 });
  });
});

describe('a server address that is not a URL', () => {
  it('defers the cycle, as a missing one does: no row is at fault', async () => {
    process.env.CHORD_CLOUD_API_URL = 'api.example';
    const outcome = await processSyncRow(queuedRow(), async () => {
      await fetch(`${cloudApiBase()}/work-items`);
      return { ok: true };
    });

    expect(outcome).toEqual({ proceed: false, delivered: false });
    expect(db.select().from(syncQueue).get()).toMatchObject({ status: 'pending', retryCount: 0 });
  });
});
