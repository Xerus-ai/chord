import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readTrustedProxyHops } from './middleware/client-ip';

/**
 * Who the sign-in endpoints think is calling, and what an anonymous caller
 * can make them keep (devstation-tv8n.43): the real app on a real port, with
 * each request carrying the X-Forwarded-For one appending proxy would send.
 */
let server: Server | null = null;

async function loadServer(trustProxy: string | undefined) {
  vi.resetModules();
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('DEV_MODE', '');
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_trust_proxy_test');
  vi.stubEnv('TRUST_PROXY', trustProxy);
  return import('./server');
}

async function start(maxPendingCodes?: number): Promise<string> {
  const { createApp } = await loadServer('1');
  const { ConnectionManager } = await import('./ws/connection-manager');
  const { PendingAuthCodes } = await import('./pending-auth-codes');
  const app = createApp(new ConnectionManager(), new PendingAuthCodes(maxPendingCodes));
  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
  vi.unstubAllEnvs();
});

describe('TRUST_PROXY', () => {
  // Each load is the whole server's module graph, seconds on a busy CI runner: one refused value and
  // one accepted value go through it, the rest through the reader it calls at boot.
  it('stops the server at boot on a value that is no hop count', async () => {
    await expect(loadServer('true')).rejects.toThrow(/TRUST_PROXY must be/);
    await expect(loadServer('2')).resolves.toHaveProperty('createApp');
  }, 30_000);

  it('takes a hop count and nothing else', () => {
    for (const value of ['true', 'false', '0', '-1', '1.5', 'loopback', '']) {
      vi.stubEnv('TRUST_PROXY', value);
      expect(readTrustedProxyHops, value).toThrow(/TRUST_PROXY must be/);
    }
    for (const [value, hops] of [
      [undefined, null],
      ['1', 1],
      ['2', 2],
    ] as const) {
      vi.stubEnv('TRUST_PROXY', value);
      expect(readTrustedProxyHops()).toBe(hops);
    }
  });

  it('keys the sign-in limits on the address the proxy saw, whatever the client claims', async () => {
    const base = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) {
      const res = await fetch(`${base}/auth/poll?state=s`, {
        headers: { 'X-Forwarded-For': `198.51.100.${i}, 203.0.113.9` },
      });
      statuses.push(res.status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(60);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('sign-in codes waiting for the desktop', () => {
  const callback = (base: string, query: Record<string, string>) =>
    fetch(`${base}/auth/callback?${new URLSearchParams(query)}`);
  const poll = async (base: string, state: string) =>
    ((await (await fetch(`${base}/auth/poll?state=${state}`)).json()) as { code: string | null })
      .code;

  it('hands a code over once', async () => {
    const base = await start();
    expect((await callback(base, { state: 'a', code: 'one' })).status).toBe(200);
    expect(await poll(base, 'a')).toBe('one');
    expect(await poll(base, 'a')).toBeNull();
  });

  it('answers 503 once it holds all it may, and takes new ones after a hand-over', async () => {
    const base = await start(2);
    expect((await callback(base, { state: 'a', code: '1' })).status).toBe(200);
    expect((await callback(base, { state: 'b', code: '2' })).status).toBe(200);
    expect((await callback(base, { state: 'c', code: '3' })).status).toBe(503);
    // A browser refresh of a sign-in already held is not a new one.
    expect((await callback(base, { state: 'a', code: '1b' })).status).toBe(200);
    expect(await poll(base, 'a')).toBe('1b');
    expect((await callback(base, { state: 'c', code: '3' })).status).toBe(200);
  });

  it('refuses a state or code longer than any real one, or sent twice', async () => {
    const base = await start();
    expect((await callback(base, { state: 'x'.repeat(4096), code: 'c' })).status).toBe(400);
    expect((await callback(base, { state: 's', code: 'x'.repeat(4096) })).status).toBe(400);
    expect((await fetch(`${base}/auth/callback?state=s&state=t&code=c`)).status).toBe(400);
    expect(await poll(base, 's')).toBeNull();
  });
});
