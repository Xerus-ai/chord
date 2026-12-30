import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * What is stored when a sign-in is already landing (WorkOS has exchanged its code) as the next
 * thing happens. The bugs these catch: two people's tokens and profiles written over each other,
 * and a sign-out whose cleared session a landing sign-in fills again.
 *
 * The real account service, credential store and database; real HTTP on loopback for the
 * sign-in server and WorkOS. Electron supplies the test keychain and browser opener.
 */
vi.mock('electron', async () => {
  const { testSafeStorage } = await import('../_testing/test-keychain');
  const { testExternalOpener } = await import('@main/core/app/_testing/test-external-opener');
  return { safeStorage: testSafeStorage(), shell: testExternalOpener(), app: {}, clipboard: {} };
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

let server: Server;
let serverUrl = '';
const realFetch = globalThis.fetch;
vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  return realFetch(url.replace('https://api.workos.com', serverUrl), init);
});

const { KV } = await import('@main/db/kv');
const { ACCOUNT_CONFIG } = await import('../config');
const { ChordAccountService } = await import('./chord-account-service');
const { accountCredentialStore } = await import('./credential-store');

/** Who the browser signs in, in turn. */
let people: string[] = [];
/** The profile sync of a landing sign-in, held until the test answers it. */
let heldSyncs: ServerResponse[] = [];

const stored = async () => {
  const kv = new KV<{ profile: { userId: string; hasAccount: boolean }; refreshToken: string }>(
    'account'
  );
  const profile = await kv.get('profile');
  return {
    accessToken: await accountCredentialStore.get(),
    refreshToken: await kv.get('refreshToken'),
    userId: profile?.userId,
    hasAccount: profile?.hasAccount,
  };
};

const answer = (res: ServerResponse, body: unknown) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};
const heldSync = () =>
  vi.waitFor(() => {
    expect(heldSyncs).toHaveLength(1);
    return heldSyncs.shift()!;
  });
const orWaiting = (promise: Promise<unknown>) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('waiting'), 200))]);

beforeEach(async () => {
  heldSyncs = [];
  server = createServer((req, res) => {
    if (req.url?.startsWith('/auth/poll')) return answer(res, { code: 'code-1' });
    if (req.url === '/auth/sync-profile') return heldSyncs.push(res);
    const who = people.shift()!;
    return answer(res, {
      access_token: `access-${who}`,
      refresh_token: `refresh-${who}`,
      organization_id: 'org_1',
      user: { object: 'user', id: who, email: `${who}@example.com` },
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ACCOUNT_CONFIG.authServer.baseUrl = serverUrl;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it("a sign-in started while another lands ends with the second person's session, whole", async () => {
  people = ['ada', 'grace'];
  const service = new ChordAccountService();
  const first = service.signIn();
  const adaSync = await heldSync();
  const second = service.signIn();
  expect(await orWaiting(second)).toBe('waiting');
  expect(await stored()).toMatchObject({ accessToken: 'access-ada', userId: 'ada' });

  answer(adaSync, {});
  expect((await first).user.userId).toBe('ada');
  answer(await heldSync(), {});
  expect((await second).user.userId).toBe('grace');
  expect(await stored()).toEqual({
    accessToken: 'access-grace',
    refreshToken: 'refresh-grace',
    userId: 'grace',
    hasAccount: true,
  });
});

it('signing out while a sign-in lands waits for it, and leaves nobody signed in', async () => {
  people = ['ada'];
  const service = new ChordAccountService();
  const signIn = service.signIn();
  const sync = await heldSync();
  const signOut = service.signOut().then(() => 'signed out');
  expect(await orWaiting(signOut)).toBe('waiting');

  answer(sync, {});
  await signIn;
  expect(await signOut).toBe('signed out');
  expect(await stored()).toMatchObject({ accessToken: null, refreshToken: '', hasAccount: false });
  expect((await service.getSession()).isSignedIn).toBe(false);
});
