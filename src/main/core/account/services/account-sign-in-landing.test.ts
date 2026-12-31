import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answerJson, closeServers, sendWorkosTo, startServer } from '../_testing/sign-in-servers';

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

const { KV } = await import('@main/db/kv');
const { ACCOUNT_CONFIG } = await import('../config');
const { ChordAccountService } = await import('./chord-account-service');
const { accountCredentialStore } = await import('./credential-store');

/** Who the browser signs in, in turn. */
let people: string[] = [];
/** Answers the profile sync of a landing sign-in, which waits for it. */
let heldSyncs: (() => void)[] = [];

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

const heldSync = () =>
  vi.waitFor(() => {
    expect(heldSyncs).toHaveLength(1);
    return heldSyncs.shift()!;
  }, 10_000);
const orWaiting = (promise: Promise<unknown>) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('waiting'), 200))]);

beforeEach(async () => {
  heldSyncs = [];
  const url = await startServer((req, res) => {
    if (req.url?.startsWith('/auth/poll')) return answerJson({ code: 'code-1' })(req, res);
    if (req.url === '/auth/sync-profile') {
      heldSyncs.push(() => answerJson({})(req, res));
      return;
    }
    const who = people.shift()!;
    answerJson({
      access_token: `access-${who}`,
      refresh_token: `refresh-${who}`,
      organization_id: 'org_1',
      user: { object: 'user', id: who, email: `${who}@example.com` },
    })(req, res);
  });
  sendWorkosTo(url);
  ACCOUNT_CONFIG.authServer.baseUrl = url;
});

afterEach(closeServers);

it("a sign-in started while another lands ends with the second person's session, whole", async () => {
  people = ['ada', 'grace'];
  const service = new ChordAccountService();
  const first = service.signIn();
  const answerAdasSync = await heldSync();
  const second = service.signIn();
  expect(await orWaiting(second)).toBe('waiting');
  expect(await stored()).toMatchObject({ accessToken: 'access-ada', userId: 'ada' });

  answerAdasSync();
  expect((await first).user.userId).toBe('ada');
  (await heldSync())();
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
  const answerSync = await heldSync();
  const signOut = service.signOut().then(() => 'signed out');
  expect(await orWaiting(signOut)).toBe('waiting');

  answerSync();
  await signIn;
  expect(await signOut).toBe('signed out');
  expect(await stored()).toMatchObject({ accessToken: null, refreshToken: '', hasAccount: false });
  expect((await service.getSession()).isSignedIn).toBe(false);
});
