import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The startup reconcile beside edits made before and while it runs
 * (devstation-zb8y.14): what it queues must not undo a newer edit, and what
 * failed with an item's create must go out once the create does.
 *
 * Real SQLite from the shipped migrations, the real account path, and a local
 * HTTP server that keeps work items as routes/work-items.ts does.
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
const { appSettingsService } = await import('@main/core/settings/settings-service');
const { syncQueueService } = await import('./sync-queue-service');
const { updateWorkItem } = await import('./work-item-crud');

const ITEM = 'cccccccc-3333-4333-8333-333333333333';

type Item = Record<string, unknown>;

const cloud = new Map<string, Item>();
/** The status every write is refused with, null while the cloud is up. */
let outage: number | null = null;
let server: Server;
const originalApiUrl = process.env.CHORD_CLOUD_API_URL;

/** Applies one write; a repeated create answers the stored item and ignores what it carries. */
function apply(method: string, id: string, body: Item): [number, unknown] {
  const stored = cloud.get(id);
  if (method === 'POST') {
    if (stored) return [200, stored];
    const { pr_url: _url, pr_number: _number, ...known } = body;
    cloud.set(id, { repo_name: null, branch_name: null, ...known, version_number: 1 });
    return [201, cloud.get(id)];
  }
  if (!stored) return [404, { error: 'Not found' }];
  const { expected_version: _expected, ...fields } = body;
  cloud.set(id, { ...stored, ...fields, version_number: Number(stored.version_number) + 1 });
  return [200, cloud.get(id)];
}

beforeAll(async () => {
  await signInTestAccount({ username: 'reconciler', email: 'reconciler@example.com' });
  await db.insert(repos).values({ id: 'r-order', alias: 'repo', path: '/tmp/order' });
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const reply = (status: number, body: unknown) =>
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/auth/sync-profile') return reply(200, { org_id: 'org-order' });
      if (req.method === 'GET') return reply(200, [...cloud.values()]);
      if (outage !== null) return reply(outage, { error: 'outage' });
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Item;
      const id = (body.id as string | undefined) ?? req.url!.split('/')[2];
      return reply(...apply(req.method!, id, body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.CHORD_CLOUD_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  cloud.clear();
  outage = null;
  db.delete(syncQueue).run();
  db.delete(workItems).run();
  db.insert(workItems)
    .values({ id: ITEM, name: 'old', repoId: 'r-order', repoPath: '/tmp/order' })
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

const setItem = (fields: Partial<typeof workItems.$inferInsert>) =>
  db.update(workItems).set(fields).where(eq(workItems.id, ITEM)).run();

const queued = () => db.select().from(syncQueue).all();

/** Queues the create as provisioning does once the workspace is ready: from the row as it is. */
function enqueueCreate(): void {
  const item = db.select().from(workItems).where(eq(workItems.id, ITEM)).get()!;
  syncQueueService.enqueueCreate({
    id: ITEM,
    name: item.name,
    status: 'active',
    general_access: 'invited',
    general_role: 'view',
  });
}

/** Drains until nothing waits, each cycle past the backoff of the one before. */
async function drainAll(): Promise<void> {
  for (let cycle = 0; cycle < 20; cycle++) {
    await syncQueueService.processQueue();
    const waiting = queued().filter((row) => row.status === 'pending');
    if (waiting.length === 0) return;
    db.update(syncQueue).set({ lastAttemptedAt: 1 }).where(eq(syncQueue.status, 'pending')).run();
  }
  throw new Error('the queue did not settle');
}

/** Runs the reconcile with `change` made once it has asked the cloud and waits for its settings. */
async function reconcileWhile(change: () => void): Promise<void> {
  const read = appSettingsService.get.bind(appSettingsService);
  const spy = vi.spyOn(appSettingsService, 'get').mockImplementation(async (key) => {
    const value = await read(key);
    if (key === 'sharing') change();
    return value as never;
  });
  await syncQueueService.reconcileLocalWorkItems();
  spy.mockRestore();
}

describe('after a create failed for good', () => {
  it('the next start delivers it and the edits that failed with it', async () => {
    const link = { pr_url: 'https://example.com/pull/7', pr_number: 7 };
    enqueueCreate();
    syncQueueService.enqueueUpdate(ITEM, { name: 'renamed', ...link });
    outage = 500;
    await drainAll();
    expect(queued().map((row) => row.status)).toEqual(['failed', 'failed']);

    outage = null;
    await syncQueueService.reconcileLocalWorkItems();
    await drainAll();

    expect(cloud.get(ITEM)).toMatchObject({ name: 'renamed', ...link });
    expect(queued()).toEqual([]);
  });
});

describe('an edit made while the startup reconcile runs', () => {
  it('is not undone by the create the reconcile queues after it', async () => {
    await reconcileWhile(() => syncQueueService.enqueueUpdate(ITEM, { name: 'renamed' }));
    await drainAll();

    expect(cloud.get(ITEM)).toMatchObject({ name: 'renamed' });
  });

  it('is not undone by the branch the reconcile read before it', async () => {
    enqueueCreate();
    await drainAll();
    setItem({ branchName: 'feat/before' });

    await reconcileWhile(() => {
      setItem({ branchName: 'feat/after' });
      syncQueueService.enqueueUpdate(ITEM, { branch_name: 'feat/after' });
    });
    await drainAll();

    expect(cloud.get(ITEM)).toMatchObject({ branch_name: 'feat/after' });
  });

  it('is not undone by a create from before the item was ready', async () => {
    setItem({ provisionStatus: 'provisioning' });

    await reconcileWhile(() => {
      setItem({ name: 'new', provisionStatus: 'ready' });
      enqueueCreate();
    });
    await drainAll();

    expect(cloud.get(ITEM)).toMatchObject({ name: 'new' });
  });
});

describe('an item whose workspace is not ready', () => {
  it.each(['provisioning', 'failed'])('keeps an edit made while it is %s', async (status) => {
    setItem({ provisionStatus: status });
    await syncQueueService.reconcileLocalWorkItems();
    await drainAll();
    expect(cloud.has(ITEM)).toBe(false);

    await updateWorkItem({ id: ITEM, name: 'new' });
    setItem({ provisionStatus: 'ready' });
    enqueueCreate();
    await drainAll();

    expect(cloud.get(ITEM)).toMatchObject({ name: 'new' });
  });
});
