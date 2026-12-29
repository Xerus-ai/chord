import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerRPCRouter } from '@shared/ipc/rpc';

/**
 * Main decides which server gets the account's token. Two real HTTP servers:
 * the configured sync server, and one a caller names. The bug this catches is
 * a request, token and all, going to the second.
 */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return {
    ...electronWithTestKeychain(),
    app: { getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  };
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

type Seen = { url: string; authorization: string | undefined };

async function listen(seen: Seen[]): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', authorization: req.headers.authorization });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('[]');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const atSyncServer: Seen[] = [];
const atNamedServer: Seen[] = [];
const syncServer = await listen(atSyncServer);
const namedServer = await listen(atNamedServer);
vi.stubEnv('CHORD_CLOUD_API_URL', syncServer.base);

const { signInTestAccount } = await import('@main/core/account/_testing/test-account');
const { encryptedAppSecretsStore } = await import('@main/core/secrets/encrypted-app-secrets-store');
const { openRouterController } = await import('./controller');

type Listener = Parameters<IpcMain['handle']>[1];
const listeners = new Map<string, Listener>();
registerRPCRouter(
  { openRouter: openRouterController },
  { handle: (channel, listener) => void listeners.set(channel, listener) },
  () => {}
);

/** As IPC delivers it: any value, whatever the procedure's types say. */
const generate = async (args: unknown): Promise<unknown> =>
  listeners.get('openRouter.generateTeamPulse')!({} as IpcMainInvokeEvent, args);

beforeAll(async () => {
  await signInTestAccount({ username: 'vera', email: 'vera@example.com' });
  await encryptedAppSecretsStore.setSecret('chord-openrouter-api-key', 'test-key');
});

beforeEach(() => {
  atSyncServer.length = 0;
  atNamedServer.length = 0;
});

afterAll(() => {
  vi.unstubAllEnvs();
  syncServer.server.close();
  namedServer.server.close();
});

describe('Team Pulse generation', () => {
  it('reads the activity from the configured sync server', async () => {
    await expect(generate({ orgId: 'org-v' })).resolves.toEqual({ success: true, count: 0 });
    expect(atSyncServer).toEqual([
      {
        url: '/team-pulse/org-v/activity-context',
        authorization: expect.stringMatching(/^Bearer .+/) as string,
      },
    ]);
  });

  it('sends nothing to a server the caller names', async () => {
    await expect(generate({ orgId: 'org-v', cloudApiBase: namedServer.base })).rejects.toThrow(
      'cloudApiBase'
    );
    expect(atNamedServer).toEqual([]);
  });

  it('keeps an organization id inside its own path segment', async () => {
    await expect(generate({ orgId: '../work-items?x=' })).rejects.toThrow('orgId');
    expect(atSyncServer).toEqual([]);
  });
});
