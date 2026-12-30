import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { formatWithOptions } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';

/**
 * What the renderer is answered when a sign-in ends without a session. The bugs these catch: a
 * cancelled sign-in reported as a failure (Settings then says "Sign in failed" to someone who
 * chose to stop), and the text of a caught error shown as it is.
 *
 * The real controller, service and database, with real HTTP on loopback for the sign-in server
 * and WorkOS. Electron has the test keychain, unavailable here, and the test browser opener.
 */
vi.mock('electron', async () => {
  const { testSafeStorage } = await import('./_testing/test-keychain');
  const { testExternalOpener } = await import('@main/core/app/_testing/test-external-opener');
  return {
    safeStorage: testSafeStorage({ available: false }),
    shell: testExternalOpener(),
    app: {},
    clipboard: {},
  };
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

let workosUrl = '';
const realFetch = globalThis.fetch;
vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  return realFetch(url.replace('https://api.workos.com', workosUrl), init);
});

const { ACCOUNT_CONFIG } = await import('./config');
const { accountController } = await import('./controller');

const servers: Server[] = [];

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const json = (body: unknown): RequestListener => {
  return (_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };
};

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('a cancelled sign-in is answered as cancelled', async () => {
  let polled = false;
  ACCOUNT_CONFIG.authServer.baseUrl = await listen((req, res) => {
    polled = true;
    json({ code: null })(req, res);
  });
  const answer = accountController.signIn();
  await vi.waitFor(() => expect(polled).toBe(true));
  accountController.cancelSignIn();
  expect(await answer).toMatchObject({ success: false, cancelled: true });
});

it('an error nobody wrote for the person is not shown to them as it is', async () => {
  ACCOUNT_CONFIG.authServer.baseUrl = await listen(json({ code: 'code-1' }));
  workosUrl = await listen(
    json({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      user: { object: 'user', id: 'user_1', email: 'ada@example.com' },
    })
  );
  // the exchange works and the keychain then refuses the token
  const answer = await accountController.signIn();
  expect(answer).toMatchObject({ success: false, cancelled: false });
  const { error } = answer as { error: string };
  expect(error).toMatch(/sign-in failed/i);
  expect(error).not.toMatch(/secret storage/i);
});

it('the log names what WorkOS answered without the token in its answer', async () => {
  const logged: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(formatWithOptions({ depth: 10 }, ...args));
  });
  ACCOUNT_CONFIG.authServer.baseUrl = await listen(json({ code: 'code-1' }));
  workosUrl = await listen((req, res) => {
    res.statusCode = 403;
    json({
      code: 'organization_selection_required',
      message: 'The user must choose an organization to finish their authentication.',
      pending_authentication_token: 'secret-pending-token',
      user: { object: 'user', id: 'user_1', email: 'ada@example.com' },
    })(req, res);
  });
  expect(await accountController.signIn()).toMatchObject({ success: false, cancelled: false });
  const text = logged.join('\n');
  expect(text).toMatch(/403|organization_selection_required/);
  expect(text).not.toMatch(/secret-pending-token|ada@example\.com/);
});
