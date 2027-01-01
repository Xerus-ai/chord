import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { CHORD_VERSION_PARAM, MIN_DESKTOP_VERSION } from '@chord/protocol';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { MessageType } from '@hocuspocus/server';
import * as decoding from 'lib0/decoding';
import { vi } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { authFrame, freePort, syncRequestFrame } from './test-collab-client.js';

/** TEST-ONLY: the real createHocuspocusServer on a real port, and the clients a suite opens on it. */

export let port: number;
export let slowDocumentLoads: (ms: number) => void;
export let joinedConnections: () => number;
export let openDocuments: () => number;
/** The server closes the document for everyone who has it open; their sockets stay open. */
export let closeDocument: (name: string) => void;
let stop: () => Promise<void>;
let dataDir: string;
const home = process.cwd();
const sockets: WebSocket[] = [];

export async function startCollab(env: { DEV_MODE: string; TRUST_PROXY?: string }): Promise<void> {
  vi.resetModules();
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_collab_limits_test');
  vi.stubEnv('DEV_MODE', env.DEV_MODE);
  vi.stubEnv('TRUST_PROXY', env.TRUST_PROXY);
  // Without a database the server keeps documents under its working directory.
  dataDir = await mkdtemp(join(tmpdir(), 'chord-collab-limits-'));
  process.chdir(dataDir);
  const { createHocuspocusServer } = await import('./hocuspocus.js');
  port = await freePort();
  const server = createHocuspocusServer(port);
  await server.listen();
  slowDocumentLoads = (ms) =>
    server.hocuspocus.configuration.extensions.push({
      onLoadDocument: () => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  joinedConnections = () => server.hocuspocus.getConnectionsCount();
  openDocuments = () => server.hocuspocus.getDocumentsCount();
  closeDocument = (name) => server.hocuspocus.closeConnections(name);
  stop = () => server.destroy();
}

export async function stopCollab(): Promise<void> {
  vi.useRealTimers();
  for (const socket of sockets.splice(0)) socket.terminate();
  await stop();
  process.chdir(home);
  await rm(dataDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
}

export function connect(headers: Record<string, string> = {}, query = ''): WebSocket {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${query}`, { headers });
  socket.on('error', () => {});
  sockets.push(socket);
  return socket;
}

export function openDocument(name: string) {
  const websocketProvider = new HocuspocusProviderWebsocket({
    url: `ws://127.0.0.1:${port}?${CHORD_VERSION_PARAM}=${MIN_DESKTOP_VERSION}`,
    WebSocketPolyfill: WebSocket,
  });
  const document = new Y.Doc();
  const provider = new HocuspocusProvider({
    websocketProvider,
    name,
    document,
    token: 'dev',
  });
  let closes = 0;
  websocketProvider.on('close', () => (closes += 1));
  provider.attach();
  return {
    document,
    provider,
    closes: () => closes,
    raw: () => websocketProvider.webSocket as unknown as WebSocket,
    destroy: () => {
      provider.destroy();
      websocketProvider.destroy();
    },
  };
}

/** Signs an open socket in to `address`, as Hocuspocus names it: `document` or `document\0session`. */
export async function joinDocument(socket: WebSocket, address: string): Promise<void> {
  // The server answers a first sync request only once the document is joined.
  const answered = new Promise<void>((resolve) => {
    socket.on('message', (data: Buffer) => {
      const decoder = decoding.createDecoder(data);
      decoding.readVarString(decoder);
      if (decoding.readVarUint(decoder) === MessageType.Sync) resolve();
    });
  });
  socket.send(authFrame(address));
  socket.send(syncRequestFrame(address));
  await answered;
}

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

/** The memory something still holds, garbage left out. */
export function heldMemory(): NodeJS.MemoryUsage {
  collectGarbage();
  return process.memoryUsage();
}
