import { randomUUID } from 'node:crypto';
import type { ServerEvent } from '@chord/protocol';
import { neonConfig } from '@neondatabase/serverless';
import type { and as AndFn, eq as EqFn } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';
import type { ServerSchema } from '../db/server-schema.js';
import { createTestDatabase } from '../db/test-database.js';
import type { AuthenticatedWebSocket, ConnectionManager } from './connection-manager.js';

/**
 * Who hears that a user came online or went offline (devstation-tv8n.41),
 * against the migrated schema and the real ConnectionManager. The bug these
 * catch: recipients picked by the token's org claim, which is null for a
 * normal sign-in, so strangers from every team heard each other and real
 * teammates did not.
 *
 * "Heard nothing" is asserted only once a teammate has the same event: one
 * change is delivered to everybody in one go, so by then it would be there.
 */
// The server project runs many suites at once: a slow machine is not a failure.
vi.setConfig({ testTimeout: 30_000 });
const PATIENT = { timeout: 10_000 };

interface Client {
  userId: string;
  ws: AuthenticatedWebSocket;
  frames: ServerEvent[];
  /** `online` / `offline` heard about `userId`, in order. */
  heard(userId: string): string[];
}

describe('teammate presence (real DB)', () => {
  const testDb = createTestDatabase();
  vi.stubEnv('DATABASE_URL', testDb.url);
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_test');
  vi.stubEnv('DEV_MODE', '');

  let db: Database;
  let s: ServerSchema;
  let and: typeof AndFn;
  let eq: typeof EqFn;
  let createManager: () => ConnectionManager;
  let manager: ConnectionManager;

  beforeAll(async () => {
    await testDb.start();
    db = (await import('../db/client.js')).db;
    ({ serverSchema: s } = await import('../db/server-schema.js'));
    ({ and, eq } = await import('drizzle-orm'));
    const { ConnectionManager: Manager } = await import('./connection-manager.js');
    createManager = () => new Manager();
  });

  beforeEach(() => {
    manager = createManager();
  });

  afterAll(() => testDb.stop());

  async function makeUser(): Promise<string> {
    const id = `presence_${randomUUID()}`;
    await db.insert(s.users).values({ id, email: `${id}@test.example.com` });
    return id;
  }

  async function join(orgId: string, userId: string): Promise<void> {
    await db.insert(s.orgMemberships).values({ org_id: orgId, user_id: userId });
  }

  async function leave(orgId: string, userId: string): Promise<void> {
    await db
      .delete(s.orgMemberships)
      .where(and(eq(s.orgMemberships.org_id, orgId), eq(s.orgMemberships.user_id, userId)));
  }

  async function makeTeam(...memberIds: string[]): Promise<string> {
    const id = `presence_${randomUUID()}`;
    await db.insert(s.organizations).values({ id, name: 'team' });
    for (const userId of memberIds) await join(id, userId);
    return id;
  }

  /** Opens a window; `orgClaim` is the token's org_id, null as in a sign-in without a workspace. */
  function connect(userId: string, orgClaim: string | null = null): Client {
    const frames: ServerEvent[] = [];
    const ws = {
      user: {
        userId,
        orgId: orgClaim,
        role: null,
        email: `${userId}@test.example.com`,
        permissions: [],
        sessionId: `session_${userId}`,
      },
      clientType: 'renderer',
      deviceId: null,
      readyState: 1,
      OPEN: 1,
      bufferedAmount: 0,
      send: (raw: string) => frames.push(JSON.parse(raw) as ServerEvent),
      on: () => {},
      terminate: () => {},
    } as unknown as AuthenticatedWebSocket;
    manager.addConnection(ws);
    return {
      userId,
      ws,
      frames,
      heard: (about) =>
        frames.flatMap((frame) =>
          frame.type === 'presence_changed' && frame.payload.user_id === about
            ? [frame.payload.status]
            : []
        ),
    };
  }

  const hears = (client: Client, about: string, statuses: string[]) =>
    vi.waitFor(() => expect(client.heard(about)).toEqual(statuses), PATIENT);

  it('tells nothing to a user of another team when neither token names an org', async () => {
    const [alice, bob, mallory] = [await makeUser(), await makeUser(), await makeUser()];
    await makeTeam(alice, bob);
    await makeTeam(mallory);
    const stranger = connect(mallory);
    const teammate = connect(bob);

    const window = connect(alice);
    await hears(teammate, alice, ['online']);
    expect(stranger.heard(alice)).toEqual([]);

    manager.handleDisconnect(window.ws);
    await hears(teammate, alice, ['online', 'offline']);
    expect(stranger.heard(alice)).toEqual([]);
    expect(stranger.heard(bob)).toEqual([]);
  });

  it('tells a teammate whose token names another workspace', async () => {
    const [alice, bob] = [await makeUser(), await makeUser()];
    await makeTeam(alice, bob);
    const bobsOtherTeam = await makeTeam(bob);
    const teammate = connect(bob, bobsOtherTeam);

    const window = connect(alice);
    await hears(teammate, alice, ['online']);
    manager.handleDisconnect(window.ws);
    await hears(teammate, alice, ['online', 'offline']);
    // The app clears a viewer only on an offline that names no work item.
    expect(teammate.frames.at(-1)).toMatchObject({
      type: 'presence_changed',
      payload: { user_id: alice, status: 'offline', work_item_id: null },
    });
  });

  it('gives no presence to or from a user whose token names a team they are not in', async () => {
    const [alice, bob, removed] = [await makeUser(), await makeUser(), await makeUser()];
    const team = await makeTeam(alice, bob);
    const teammate = connect(bob, team);
    const outsider = connect(removed, team);

    const window = connect(alice, team);
    await hears(teammate, alice, ['online']);
    expect(outsider.heard(alice)).toEqual([]);

    manager.handleDisconnect(outsider.ws);
    // A later change, so the outsider's own would have arrived before it.
    manager.handleDisconnect(window.ws);
    await hears(teammate, alice, ['online', 'offline']);
    expect(teammate.heard(removed)).toEqual([]);
  });

  it('follows a team change made while the socket is open', async () => {
    const [alice, bob, carol] = [await makeUser(), await makeUser(), await makeUser()];
    const team = await makeTeam(alice, bob);
    const witness = connect(bob);
    const mover = connect(carol);

    connect(alice);
    await hears(witness, alice, ['online']);
    expect(mover.heard(alice)).toEqual([]);

    await join(team, carol);
    const second = connect(alice);
    await hears(mover, alice, ['online']);

    await leave(team, carol);
    manager.handleDisconnect(second.ws);
    connect(alice);
    await hears(witness, alice, ['online', 'online', 'online']);
    expect(mover.heard(alice)).toEqual(['online']);
  });

  it("sends one frame to a teammate of two shared teams and none to the user's own windows", async () => {
    const [alice, bob] = [await makeUser(), await makeUser()];
    await makeTeam(alice, bob);
    await makeTeam(alice, bob);
    const teammate = connect(bob);
    const firstWindow = connect(alice);
    await hears(teammate, alice, ['online']);

    connect(alice);
    await hears(teammate, alice, ['online', 'online']);
    expect(firstWindow.heard(alice)).toEqual([]);
  });

  it('stays quiet while the user still has another window open', async () => {
    const [alice, bob] = [await makeUser(), await makeUser()];
    await makeTeam(alice, bob);
    const teammate = connect(bob);
    const first = connect(alice);
    const second = connect(alice);
    await hears(teammate, alice, ['online', 'online']);

    manager.handleDisconnect(first.ws);
    manager.handleDisconnect(second.ws);
    await hears(teammate, alice, ['online', 'online', 'offline']);
  });

  it('ends on offline when a window closes before its online could be sent', async () => {
    const [alice, bob, carol] = [await makeUser(), await makeUser(), await makeUser()];
    await makeTeam(alice, bob, carol);
    const teammate = connect(bob);

    // The database answers the first read of alice's teammates last.
    const transport = neonConfig.fetchFunction ?? fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    neonConfig.fetchFunction = async (url: string, init: RequestInit) => {
      const body = String(init.body);
      if (body.includes('org_memberships') && body.includes(alice) && ++reads === 1) await held;
      return transport(url, init);
    };
    try {
      const window = connect(alice);
      manager.handleDisconnect(window.ws);
      await vi.waitFor(() => expect(teammate.heard(alice).at(-1)).toBe('offline'), PATIENT);
      // Alice's connect and disconnect both read, and the first is still held.
      expect(reads).toBe(2);
      expect(teammate.heard(alice)).toEqual(['offline']);
      release();
      await hears(teammate, alice, ['offline', 'offline']);
      // Read after the held one, so what that one sends is in by then.
      connect(carol);
      await hears(teammate, carol, ['online']);
      expect(teammate.heard(alice).at(-1)).toBe('offline');
    } finally {
      release();
      neonConfig.fetchFunction = transport;
    }
  });
});
