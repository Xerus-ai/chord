import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Edits to one item that do not reach the cloud at the first try
 * (devstation-zb8y.14). The bugs are an older edit sent after a newer one, by a
 * retry or by "Retry all", which then wins in the cloud; and an edit that is
 * never applied because it travelled in a create the server had stored already.
 *
 * Real SQLite from the shipped migrations, the real account path, and a local
 * HTTP server that keeps work items as routes/work-items.ts does: a repeated
 * create answers the stored item and ignores what it carries, a create drops the
 * pull request fields its schema lacks, and an empty name is refused.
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

/** Already in the cloud when a test starts. */
const STORED = 'aaaaaaaa-1111-4111-8111-111111111111';
/** Made on this device, not sent yet. */
const FRESH = 'bbbbbbbb-2222-4222-8222-222222222222';

type Item = Record<string, unknown>;
/** What becomes of one request: answered, lost before or after the server acted on it, or an error. */
type Fate = 'answer' | 'lost' | 'stored but lost' | number;

let cloud: Map<string, Item>;
/** The branch of each item's last git snapshot in the cloud. */
let snapshots: Map<string, unknown>;
let fates: Fate[] = [];
/** The writes the server got, as "METHOD name". */
let writes: string[] = [];
/** Runs while the next write is in flight. */
let whileInFlight: (() => void) | null = null;
let server: Server;
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

/** Applies one write to the cloud's items; returns the answer. */
function apply(method: string, id: string, body: Item): [number, Item] {
  const stored = cloud.get(id);
  if (method === 'POST') {
    if (stored) return [200, stored];
    const { pr_url: _url, pr_number: _number, ...known } = body;
    cloud.set(id, { ...known, version_number: 1 });
    return [201, cloud.get(id)!];
  }
  if (!stored) return [404, { error: 'Not found' }];
  if (method === 'PUT') {
    snapshots.set(id, body.branch);
    return [200, {}];
  }
  if (body.name === '') return [400, { error: 'Invalid name' }];
  const { expected_version: expected, ...fields } = body;
  if (expected !== undefined && expected !== stored.version_number) {
    return [409, { error: 'Version conflict', current: stored }];
  }
  cloud.set(id, { ...stored, ...fields, version_number: Number(stored.version_number) + 1 });
  return [200, cloud.get(id)!];
}

beforeAll(async () => {
  await signInTestAccount({ username: 'newest', email: 'newest@example.com' });
  await db.insert(repos).values({ id: 'r-newest', alias: 'repo', path: '/tmp/newest' });
  await db.insert(workItems).values(
    [STORED, FRESH].map((id) => ({
      id,
      name: id,
      repoId: 'r-newest',
      repoPath: '/tmp/newest',
    }))
  );
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/health') return reply(res, 200, { status: 'ok' });
      if (req.url === '/auth/sync-profile') return reply(res, 200, { org_id: 'org-newest' });
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Item;
      const id = (body.id as string | undefined) ?? req.url!.split('/')[2];
      writes.push(`${req.method} ${String(body.name)}`);
      whileInFlight?.();
      whileInFlight = null;
      const fate = fates.shift() ?? 'answer';
      if (fate === 'lost') return res.destroy();
      if (typeof fate === 'number') return reply(res, fate, { error: 'refused' });
      const [status, answer] = apply(req.method!, id, body);
      return fate === 'answer' ? reply(res, status, answer) : res.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.CHORD_CLOUD_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  cloud = new Map([[STORED, { id: STORED, name: 'first', version_number: 1 }]]);
  snapshots = new Map();
  fates = [];
  writes = [];
  whileInFlight = null;
  db.delete(syncQueue).run();
  db.update(workItems).set({ cloudId: null, cloudVersion: null, syncedAt: null }).run();
  db.update(workItems)
    .set({ cloudId: STORED, cloudVersion: 1, syncedAt: 1 })
    .where(eq(workItems.id, STORED))
    .run();
});

// enqueue* kicks a timed drain; every test drains explicitly instead.
afterEach(() => syncQueueService.dispose());

afterAll(async () => {
  if (originalApiUrl === undefined) delete process.env.CHORD_CLOUD_API_URL;
  else process.env.CHORD_CLOUD_API_URL = originalApiUrl;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const rename = (id: string, name: string) => syncQueueService.enqueueUpdate(id, { name });

function enqueueCreate(id: string, name: string): void {
  syncQueueService.enqueueCreate({
    id,
    name,
    status: 'active',
    general_access: 'invited',
    general_role: 'view',
  });
}

/** Drains until nothing waits. A row that backs off sits out a cycle, in which newer ones may go. */
async function drainAll(): Promise<void> {
  for (let wait = 0; wait < 20; wait++) {
    await syncQueueService.processQueue();
    await syncQueueService.processQueue();
    const waiting = db.select().from(syncQueue).where(eq(syncQueue.status, 'pending')).all();
    if (waiting.length === 0) return;
    db.update(syncQueue).set({ lastAttemptedAt: 1 }).where(eq(syncQueue.status, 'pending')).run();
  }
  throw new Error('the queue did not settle');
}

const queued = () => db.select().from(syncQueue).all();

describe('an edit made while an older one is on its way', () => {
  it.each<[string, Fate[]]>([
    ['its reply is lost', ['lost']],
    ['its reply is lost twice', ['lost', 'lost']],
    ['it was stored and its reply lost', ['stored but lost']],
    ['the server answers it with an error', [500]],
  ])('wins when %s', async (_, lost) => {
    rename(STORED, 'older');
    whileInFlight = () => rename(STORED, 'newer');
    fates = lost;
    await drainAll();

    expect(cloud.get(STORED)).toMatchObject({ name: 'newer' });
    expect(writes.lastIndexOf('PATCH older')).toBeLessThan(writes.indexOf('PATCH newer'));
    expect(queued()).toEqual([]);
  });

  it('keeps what only the older one changed', async () => {
    syncQueueService.enqueueUpdate(STORED, { name: 'older', branch_name: 'feat/older' });
    whileInFlight = () => rename(STORED, 'newer');
    fates = [500];
    await drainAll();

    expect(cloud.get(STORED)).toMatchObject({ name: 'newer', branch_name: 'feat/older' });
  });
});

describe('"Retry all" after an edit failed', () => {
  async function failFor(reason: number): Promise<void> {
    fates = [reason, reason, reason, reason, reason];
    await drainAll();
    expect(syncQueueService.getFailedOperations()).toHaveLength(1);
  }

  it('does not send it over a newer one that was delivered', async () => {
    syncQueueService.enqueueUpdate(STORED, { name: 'older', branch_name: 'feat/older' });
    await failFor(500);
    rename(STORED, 'newer');
    await drainAll();

    expect(syncQueueService.retryAllFailed()).toBe(1);
    await drainAll();
    expect(cloud.get(STORED)).toMatchObject({ name: 'newer', branch_name: 'feat/older' });
  });

  it('has nothing to send when a newer edit replaced all of it', async () => {
    rename(STORED, 'older');
    await failFor(500);
    rename(STORED, 'newer');

    expect(syncQueueService.getFailedOperations()).toEqual([]);
    await drainAll();
    expect(cloud.get(STORED)).toMatchObject({ name: 'newer' });
  });

  it('does not join an edit the server refuses to a good one', async () => {
    rename(STORED, '');
    await drainAll();
    syncQueueService.enqueueUpdate(STORED, { branch_name: 'feat/good' });

    expect(syncQueueService.retryAllFailed()).toBe(1);
    await drainAll();
    expect(cloud.get(STORED)).toMatchObject({ name: 'first', branch_name: 'feat/good' });
    expect(syncQueueService.getFailedOperations()).toHaveLength(1);
  });

  it('sends nothing older when the newer edit came during the last try', async () => {
    rename(STORED, 'older');
    fates = [500, 500, 500, 500];
    for (let attempt = 0; attempt < 4; attempt++) {
      await syncQueueService.processQueue();
      db.update(syncQueue).set({ lastAttemptedAt: 1 }).run();
    }
    fates = [500];
    whileInFlight = () => rename(STORED, 'newer');
    await drainAll();
    syncQueueService.retryAllFailed();
    await drainAll();

    expect(cloud.get(STORED)).toMatchObject({ name: 'newer' });
    expect(queued()).toEqual([]);
  });

  it('sends no older git snapshot over a newer one', async () => {
    const snapshot = (branch: string) => ({ branch }) as never;
    syncQueueService.enqueueGitState(STORED, snapshot('older'));
    fates = [500, 500, 500, 500];
    for (let attempt = 0; attempt < 4; attempt++) {
      await syncQueueService.processQueue();
      db.update(syncQueue).set({ lastAttemptedAt: 1 }).run();
    }
    fates = [500];
    whileInFlight = () => syncQueueService.enqueueGitState(STORED, snapshot('newer'));
    await drainAll();

    expect(snapshots.get(STORED)).toBe('newer');
    expect(queued()).toEqual([]);
  });
});

describe('a push that did not arrive, with a newer one queued meanwhile', () => {
  const push = (id: string, branch: string) =>
    syncQueueService.enqueueGitState(id, { branch } as never);

  it.each<[string, string, Fate[], number]>([
    ['the server answers with an error keeps its tries', STORED, [500], 1],
    ['finds no work item in the cloud spends none', FRESH, [], 0],
  ])('that %s, and holds the newer content', async (_, id, answers, retryCount) => {
    push(id, 'older');
    fates = answers;
    whileInFlight = () => push(id, 'newer');
    await syncQueueService.processQueue();

    expect(queued()).toMatchObject([{ retryCount, payload: '{"branch":"newer"}' }]);
  });
});

it('a queued edit that cannot be read does not stop the next one from being queued', () => {
  const unreadable = { entityType: 'work_item', operation: 'update', entityId: STORED };
  db.insert(syncQueue)
    .values({ ...unreadable, payload: '{bad' })
    .run();
  rename(STORED, 'newer');

  expect(queued().map((row) => row.payload)).toEqual(['{bad', '{"name":"newer"}']);
});

describe('the create of an item', () => {
  it('is not held up by an older edit that backs off', async () => {
    rename(FRESH, 'older');
    await syncQueueService.processQueue();
    expect(queued()).toMatchObject([{ operation: 'update', retryCount: 1 }]);

    enqueueCreate(FRESH, 'created');
    await syncQueueService.processQueue();
    expect(writes).toEqual(['PATCH older', 'POST created']);
  });

  it('is followed at once by the edits made before it was sent', async () => {
    enqueueCreate(FRESH, 'created');
    rename(FRESH, 'edited');
    await syncQueueService.processQueue();

    expect(writes).toEqual(['POST created', 'PATCH edited']);
  });

  it('does not undo an edit queued before it, when it was read earlier', async () => {
    rename(FRESH, 'renamed');
    enqueueCreate(FRESH, 'read before the rename');
    await drainAll();

    expect(cloud.get(FRESH)).toMatchObject({ name: 'renamed' });
  });

  it.each(['before', 'after'])('loses no pull request link set %s it is queued', async (when) => {
    const link = { pr_url: 'https://example.com/pull/7', pr_number: 7 };
    if (when === 'before') syncQueueService.enqueueUpdate(FRESH, link);
    enqueueCreate(FRESH, 'created');
    if (when === 'after') syncQueueService.enqueueUpdate(FRESH, link);
    await drainAll();

    expect(cloud.get(FRESH)).toMatchObject({ name: 'created', ...link });
  });

  it('does not swallow an edit made after its reply was lost', async () => {
    enqueueCreate(FRESH, 'created');
    fates = ['stored but lost'];
    await syncQueueService.processQueue();
    rename(FRESH, 'edited');
    await drainAll();

    expect(writes).toEqual(['POST created', 'POST created', 'PATCH edited']);
    expect(cloud.get(FRESH)).toMatchObject({ name: 'edited' });
  });

  it('does not swallow an edit when it is queued again for an item the cloud has', async () => {
    enqueueCreate(STORED, 'again');
    rename(STORED, 'edited');
    await drainAll();

    expect(cloud.get(STORED)).toMatchObject({ name: 'edited' });
  });

  it('goes before an edit though it backs off', async () => {
    enqueueCreate(FRESH, 'created');
    fates = [500];
    await syncQueueService.processQueue();
    rename(FRESH, 'edited');
    await syncQueueService.processQueue();
    expect(writes).toEqual(['POST created']);

    await drainAll();
    expect(writes).toEqual(['POST created', 'POST created', 'PATCH edited']);
  });
});

describe('an edit in flight when the app quit, with a newer one queued', () => {
  it('is given up at the next start', async () => {
    const left = (name: string, status: string) => ({
      entityType: 'work_item',
      operation: 'update',
      entityId: STORED,
      payload: JSON.stringify({ name }),
      status,
      lastAttemptedAt: status === 'processing' ? 0 : null,
    });
    db.insert(syncQueue)
      .values([left('older', 'processing'), left('newer', 'pending')])
      .run();

    syncQueueService.initialize();
    expect(queued().map((row) => JSON.parse(row.payload))).toEqual([{ name: 'newer' }]);
    syncQueueService.dispose();
    await vi.waitFor(
      async () => {
        await drainAll();
        expect(cloud.get(STORED)).toMatchObject({ name: 'newer' });
      },
      { timeout: 10_000 }
    );
  });
});
