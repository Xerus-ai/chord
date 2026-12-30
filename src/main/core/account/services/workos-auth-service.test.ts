import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestExternalOpener } from '@main/core/app/_testing/test-external-opener';

/**
 * The wait between "Sign in" and the code the browser brings back. The bugs these catch: with
 * the sign-in server down or no network, sign-in stayed pending for five minutes and then named
 * a vendor the person had never seen; and nothing could end the wait.
 *
 * Real HTTP on loopback for the sign-in server and for WorkOS (the SDK's one address is sent to
 * the local server), and the real credential store on a migrated database. Electron supplies
 * only the test keychain and the test browser opener.
 */
vi.mock('electron', async () => {
  const { testExternalOpener } = await import('@main/core/app/_testing/test-external-opener');
  const { testSafeStorage } = await import('../_testing/test-keychain');
  return {
    shell: testExternalOpener(),
    safeStorage: testSafeStorage(),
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

const { shell } = (await import('electron')) as unknown as { shell: TestExternalOpener };
const { ACCOUNT_CONFIG } = await import('../config');
const { accountCredentialStore } = await import('./credential-store');
const { AuthServerUnreachable, describeSignInFailure, SignInCancelled, SignInTimedOut } =
  await import('./sign-in-errors');
const { signInWithWorkOS } = await import('./workos-auth-service');

const FIVE_MINUTES = 5 * 60 * 1000;
const servers: Server[] = [];

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** An address nothing listens on: a port that was free a moment ago. */
async function closedAddress(): Promise<string> {
  const url = await listen(() => {});
  await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
  return url;
}

const json = (body: unknown): RequestListener => {
  return (_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };
};

/** Starts a sign-in and settles to its error, or to null when it succeeded. */
function startSignIn(signal: AbortSignal): Promise<unknown> {
  return signInWithWorkOS(signal).then(
    () => null,
    (error: unknown) => error
  );
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  shell.reset();
  await accountCredentialStore.clear();
  ACCOUNT_CONFIG.authServer.authTimeoutMs = FIVE_MINUTES;
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('with nothing listening at the sign-in server, sign-in fails within about ten seconds', async () => {
  ACCOUNT_CONFIG.authServer.baseUrl = await closedAddress();
  const startedAt = Date.now();
  const error = await startSignIn(new AbortController().signal);
  const waited = Date.now() - startedAt;
  expect(error).toBeInstanceOf(AuthServerUnreachable);
  // not at the first failure, which a passing drop of the network also causes
  expect(waited).toBeGreaterThan(8_000);
  expect(waited).toBeLessThan(11_000);
  // the log says why, one cause below fetch's own 'fetch failed'
  expect(describeSignInFailure(error as InstanceType<typeof AuthServerUnreachable>)).toMatchObject({
    reason: { code: 'ECONNREFUSED' },
  });
});

describe('cancelling', () => {
  it('ends the wait at once and stops asking the server', async () => {
    let requests = 0;
    ACCOUNT_CONFIG.authServer.baseUrl = await listen((req, res) => {
      requests += 1;
      json({ code: null })(req, res);
    });
    const attempt = new AbortController();
    const outcome = startSignIn(attempt.signal);
    await vi.waitFor(() => expect(requests).toBeGreaterThan(0));

    const cancelledAt = Date.now();
    attempt.abort(new SignInCancelled());
    expect(await outcome).toBeInstanceOf(SignInCancelled);
    expect(Date.now() - cancelledAt).toBeLessThan(500);

    const asked = requests;
    await pause(3_500); // two more turns of the poll, had it gone on
    expect(requests).toBe(asked);
  });

  it('while WorkOS exchanges the code stores no credential', async () => {
    ACCOUNT_CONFIG.authServer.baseUrl = await listen(json({ code: 'code-1' }));
    let answerExchange: (() => void) | null = null;
    workosUrl = await listen((req, res) => {
      answerExchange = () =>
        json({
          access_token: 'late-access-token',
          refresh_token: 'late-refresh-token',
          user: { object: 'user', id: 'user_1', email: 'ada@example.com' },
        })(req, res);
    });
    const attempt = new AbortController();
    const outcome = startSignIn(attempt.signal);
    const answer = await vi.waitFor(() => {
      expect(answerExchange).not.toBeNull();
      return answerExchange!;
    });

    attempt.abort(new SignInCancelled());
    expect(await outcome).toBeInstanceOf(SignInCancelled);
    answer();
    await pause(500);
    expect(await accountCredentialStore.get()).toBeNull();
  });
});

it('a sign-in cancelled before it began opens no browser', async () => {
  const attempt = new AbortController();
  attempt.abort(new SignInCancelled());
  expect(await startSignIn(attempt.signal)).toBeInstanceOf(SignInCancelled);
  expect(shell.opened()).toEqual([]);
});

describe('what the person is told', () => {
  it('a wait nobody finished in the browser times out in plain words', async () => {
    ACCOUNT_CONFIG.authServer.authTimeoutMs = 1_000;
    ACCOUNT_CONFIG.authServer.baseUrl = await listen(json({ code: null }));
    const error = await startSignIn(new AbortController().signal);
    expect(error).toBeInstanceOf(SignInTimedOut);
    expect((error as Error).message).toMatch(/browser/i);
    expect((error as Error).message).not.toMatch(/workos/i);
  });

  it('a code WorkOS refuses is said without its name or its raw answer', async () => {
    ACCOUNT_CONFIG.authServer.baseUrl = await listen(json({ code: 'code-1' }));
    workosUrl = await listen((_req, res) => {
      res.statusCode = 400;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'code-1 has expired' }));
    });
    const error = (await startSignIn(new AbortController().signal)) as Error;
    expect(error.message).toMatch(/sign/i);
    expect(error.message).not.toMatch(/workos|invalid_grant|code-1/i);
    expect(await accountCredentialStore.get()).toBeNull();
  });

  it('a browser that cannot be opened ends the sign-in, saying so', async () => {
    const open = shell.openExternal;
    shell.openExternal = async () => {
      throw new Error('No application is associated with the specified file (0x483)');
    };
    try {
      const error = (await startSignIn(new AbortController().signal)) as Error;
      expect(error.message).toMatch(/browser/i);
      expect(error.message).not.toMatch(/0x483/);
    } finally {
      shell.openExternal = open;
    }
  });
});

it('a code from the browser signs the person in and stores the session', async () => {
  let polls = 0;
  ACCOUNT_CONFIG.authServer.baseUrl = await listen((req, res) => {
    polls += 1;
    json({ code: polls > 1 ? 'code-1' : null })(req, res);
  });
  workosUrl = await listen(
    json({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      organization_id: 'org_1',
      user: { object: 'user', id: 'user_1', email: 'ada@example.com', first_name: 'Ada' },
    })
  );
  const { user, tokens } = await signInWithWorkOS(new AbortController().signal);
  expect(user).toMatchObject({ userId: 'user_1', name: 'Ada', orgId: 'org_1' });
  expect(tokens.refreshToken).toBe('refresh-token');
  expect(await accountCredentialStore.get()).toBe('access-token');
});
