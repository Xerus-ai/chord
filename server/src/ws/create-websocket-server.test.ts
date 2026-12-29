import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { CHORD_VERSION_PARAM, MIN_DESKTOP_VERSION } from '@chord/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * An upgrade request is read before anyone signs in, so whatever it holds must
 * not stop the server (devstation-tv8n.266). The bug this catches: the listener
 * parsing the caller's request target or Host header with a parser that throws,
 * which nothing catches: the process exits, and here the request never ends.
 * Real app, real port, raw TCP: a WebSocket client cannot send these requests.
 */
vi.stubEnv('DATABASE_URL', '');
vi.stubEnv('DEV_MODE', '');
vi.stubEnv('WORKOS_CLIENT_ID', 'upgrade_test');
const { createApp } = await import('../server');
const { ConnectionManager } = await import('./connection-manager');
const { createWebSocketServer } = await import('./create-websocket-server');

const CURRENT_CLIENT = `/ws?${CHORD_VERSION_PARAM}=${MIN_DESKTOP_VERSION}`;
let server: Server;
let port: number;

beforeAll(async () => {
  const manager = new ConnectionManager();
  server = createServer(createApp(manager));
  createWebSocketServer(server, manager);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** The status line the server ended a tokenless upgrade with; '' when it only closed the connection. */
function upgradeAnswer(target: string, host = 'localhost'): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error(`the server neither answered nor closed ${target} (Host: ${host})`));
    });
    socket.on('data', (chunk) => (answer += chunk.toString()));
    socket.on('error', reject);
    socket.on('close', () => resolve(answer.split('\r\n')[0]));
    socket.write(
      [
        `GET ${target} HTTP/1.1`,
        `Host: ${host}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
        '\r\n',
      ].join('\r\n')
    );
  });
}

describe('an upgrade request nobody signed', () => {
  it.each(['//', '//['])('closes one whose target is %s', async (target) => {
    expect(await upgradeAnswer(target)).toBe('');
    expect(await upgradeAnswer(CURRENT_CLIENT)).toBe('HTTP/1.1 401 Unauthorized');
  });

  it.each(['http://[', 'http://localhost/ws', '*'])(
    'answers 400 to one whose target is %s, not a path',
    async (target) => {
      expect(await upgradeAnswer(target)).toBe('HTTP/1.1 400 Bad Request');
      expect(await upgradeAnswer(CURRENT_CLIENT)).toBe('HTTP/1.1 401 Unauthorized');
    }
  );

  it.each(['[', 'a b'])('judges one to /ws whose Host is %s like any other', async (host) => {
    expect(await upgradeAnswer(CURRENT_CLIENT, host)).toBe('HTTP/1.1 401 Unauthorized');
  });
});
