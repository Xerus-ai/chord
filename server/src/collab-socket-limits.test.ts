import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { CHORD_VERSION_PARAM, MIN_DESKTOP_VERSION } from '@chord/protocol';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { MessageType } from '@hocuspocus/server';
import * as decoding from 'lib0/decoding';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  authFrame,
  closed,
  freePort,
  queryFrame,
  syncFrame,
  syncRequestFrame,
  upgradeOutcome,
} from './test-collab-client.js';

/**
 * What one collab socket may make the server hold (devstation-tv8n.42),
 * against the real createHocuspocusServer on a real port. The bugs these
 * catch: frames for a document that has not been authorized piling up in
 * memory, sockets that never sign in kept without limit, messages piling up for
 * a client that does not read them (devstation-tv8n.267), and a limit so tight
 * that it cuts off real editing.
 */
const MIB = 1024 * 1024;
// The server project runs many suites at once: a slow machine is not a failure.
vi.setConfig({ testTimeout: 30_000 });
const PATIENT = { timeout: 20_000 };

// y-protocols/auth as Hocuspocus numbers it: 0 token, 1 permission denied, 2 authenticated.
const AUTHENTICATED = 2;

let port: number;
let stop: () => Promise<void>;
let slowDocumentLoads: (ms: number) => void;
let joinedConnections: () => number;
let dataDir: string;
const home = process.cwd();
const sockets: WebSocket[] = [];

async function startCollab(env: { DEV_MODE: string; TRUST_PROXY?: string }): Promise<void> {
  vi.resetModules();
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_collab_limits_test');
  vi.stubEnv('DEV_MODE', env.DEV_MODE);
  vi.stubEnv('TRUST_PROXY', env.TRUST_PROXY);
  // Without a database the server keeps documents under its working directory.
  dataDir = await mkdtemp(join(tmpdir(), 'chord-collab-limits-'));
  process.chdir(dataDir);
  const { createHocuspocusServer } = await import('./hocuspocus');
  port = await freePort();
  const server = createHocuspocusServer(port);
  await server.listen();
  slowDocumentLoads = (ms) =>
    server.hocuspocus.configuration.extensions.push({
      onLoadDocument: () => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  joinedConnections = () => server.hocuspocus.getConnectionsCount();
  stop = () => server.destroy();
}

afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets.splice(0)) socket.terminate();
  await stop();
  process.chdir(home);
  await rm(dataDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function connect(headers: Record<string, string> = {}, query = ''): WebSocket {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${query}`, { headers });
  socket.on('error', () => {});
  sockets.push(socket);
  return socket;
}

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

/** Buffer bytes something still holds, so the test's own sent frames do not count. */
function heldBytes(): number {
  collectGarbage();
  return process.memoryUsage().arrayBuffers;
}

describe('a collab socket that has not signed in', () => {
  beforeEach(() => startCollab({ DEV_MODE: '' }));

  it('is closed instead of having its frames held in memory', async () => {
    const socket = connect();
    expect(await upgradeOutcome(socket)).toBe('open');
    const frame = syncFrame('artifact-a', MIB);
    const before = heldBytes();
    const gone = closed(socket);
    for (let i = 0; i < 50 && socket.readyState === WebSocket.OPEN; i++) {
      socket.send(frame);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await gone;
    // The client's sent copies are collected a moment after it closes.
    await vi.waitFor(() => expect(heldBytes() - before).toBeLessThan(5 * MIB), PATIENT);
  });

  it('is closed while a large frame is still arriving, not once it is complete', async () => {
    const socket = connect();
    expect(await upgradeOutcome(socket)).toBe('open');
    const gone = closed(socket);
    // A message whose last fragment never comes: no message event ever fires on the server.
    socket.send(new Uint8Array(2 * MIB), { fin: false });
    await gone;
  });

  it('is closed after many small frames for many documents', async () => {
    const socket = connect();
    expect(await upgradeOutcome(socket)).toBe('open');
    const gone = closed(socket);
    for (let i = 0; i < 1000; i++) socket.send(syncFrame(`artifact-${i}`, 1));
    await gone;
  });

  it('is closed when it has not joined a document within a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const socket = connect();
    expect(await upgradeOutcome(socket)).toBe('open');
    const gone = closed(socket);
    vi.advanceTimersByTime(60_000);
    await gone;
  });

  it('gives its place back when it is refused, so colleagues at the same address get in', async () => {
    const refused = Array.from({ length: 50 }, () => connect());
    await Promise.all(refused.map(upgradeOutcome));
    const answers = refused.map(
      (socket) => new Promise((resolve) => socket.once('message', resolve))
    );
    for (const socket of refused) socket.send(authFrame('artifact-a'));
    await Promise.all(answers);
    expect(await upgradeOutcome(connect())).toBe('open');
  });

  it('counts against a higher limit once refused, so refusals cannot pile up either', async () => {
    for (let batch = 0; batch < 10; batch++) {
      const refused = Array.from({ length: 50 }, () => connect());
      expect(new Set(await Promise.all(refused.map(upgradeOutcome)))).toEqual(new Set(['open']));
      const answers = refused.map(
        (socket) => new Promise((resolve) => socket.once('message', resolve))
      );
      for (const socket of refused) socket.send(authFrame('artifact-a'));
      await Promise.all(answers);
    }
    expect(await upgradeOutcome(connect())).toBe(429);
  });

  it('may send next to nothing more once it is refused', async () => {
    const socket = connect();
    await upgradeOutcome(socket);
    const answered = new Promise((resolve) => socket.once('message', resolve));
    socket.send(authFrame('artifact-a'));
    await answered;
    const gone = closed(socket);
    socket.send(new Uint8Array(100 * 1024), { fin: false });
    await gone;
  });

  it('gets an answer, not a crash, for an upgrade target that is not a path', async () => {
    const answer = await new Promise<string>((resolve, reject) => {
      const raw = createConnection(port, '127.0.0.1', () =>
        raw.write(
          'GET *@h/ HTTP/1.1\r\nHost: h\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
            `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`
        )
      );
      raw.on('data', (data) => resolve(data.toString()));
      raw.on('error', reject);
    });
    expect(answer).toMatch(/^HTTP\/1\.1 400 /);
    expect(await upgradeOutcome(connect())).toBe('open');
  });

  it('counts against its own address only, and gives the place back when it closes', async () => {
    const limit = 50;
    const first = Array.from({ length: limit }, () => connect());
    expect(new Set(await Promise.all(first.map(upgradeOutcome)))).toEqual(new Set(['open']));
    expect(await upgradeOutcome(connect())).toBe(429);

    const gone = closed(first[0]!);
    first[0]!.close();
    await gone;
    await vi.waitFor(async () => expect(await upgradeOutcome(connect())).toBe('open'), PATIENT);
  });
});

describe('behind the reverse proxy', () => {
  beforeEach(() => startCollab({ DEV_MODE: '', TRUST_PROXY: '1' }));

  it('limits each client address the proxy reports, not the proxy or an address the client claims', async () => {
    const flood = Array.from({ length: 50 }, (_, i) =>
      connect({ 'X-Forwarded-For': `198.51.100.${i}, 203.0.113.9` })
    );
    expect(new Set(await Promise.all(flood.map(upgradeOutcome)))).toEqual(new Set(['open']));
    expect(
      await upgradeOutcome(connect({ 'X-Forwarded-For': '198.51.100.200, 203.0.113.9' }))
    ).toBe(429);
    expect(await upgradeOutcome(connect({ 'X-Forwarded-For': '203.0.113.10' }))).toBe('open');
  });
});

describe('a signed-in collab client', () => {
  beforeEach(() => startCollab({ DEV_MODE: 'true' }));

  function openDocument(name: string) {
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

  it('syncs a document with a large embedded picture on one connection', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = openDocument(name);
    const reader = openDocument(name);
    try {
      await vi.waitFor(() => expect(author.provider.isSynced).toBe(true), PATIENT);
      const picture = 'x'.repeat(8 * MIB);
      author.document.getMap('images').set('picture', picture);
      await vi.waitFor(
        () => expect(reader.document.getMap('images').get('picture')).toBe(picture),
        {
          timeout: 10_000,
        }
      );
      expect(author.closes()).toBe(0);
    } finally {
      author.destroy();
      reader.destroy();
    }
  });

  it('sends a large local copy while the server still loads the document, on one connection', async () => {
    slowDocumentLoads(300);
    const name = `artifact-${randomUUID()}`;
    const author = openDocument(name);
    // Before the socket is open, as a local copy is replayed: sent as soon as sign-in is answered.
    const picture = 'x'.repeat(3 * MIB);
    author.document.getMap('images').set('picture', picture);
    for (let i = 0; i < 300; i++) author.document.getText('default').insert(0, 'a');
    const reader = openDocument(name);
    try {
      await vi.waitFor(
        () => expect(reader.document.getMap('images').get('picture')).toBe(picture),
        PATIENT
      );
      await vi.waitFor(() => expect(author.provider.unsyncedChanges).toBe(0), PATIENT);
      expect(author.closes()).toBe(0);
    } finally {
      author.destroy();
      reader.destroy();
    }
  });

  it('keeps editing past the limits that hold before sign-in', async () => {
    const client = openDocument(`artifact-${randomUUID()}`);
    try {
      await vi.waitFor(() => expect(client.provider.isSynced).toBe(true), PATIENT);
      const text = client.document.getText('default');
      for (let i = 0; i < 1000; i++) text.insert(text.length, 'word ');
      await vi.waitFor(() => expect(client.provider.unsyncedChanges).toBe(0), PATIENT);
      expect(client.closes()).toBe(0);
    } finally {
      client.destroy();
    }
  });

  it('is refused a document once its user has signed in to too many in a minute', async () => {
    const outcomes: number[] = [];
    for (let i = 0; i < 2; i++) {
      const socket = connect({}, `?${CHORD_VERSION_PARAM}=${MIN_DESKTOP_VERSION}`);
      socket.on('message', (data: Buffer) => {
        const decoder = decoding.createDecoder(data);
        decoding.readVarString(decoder);
        if (decoding.readVarUint(decoder) === MessageType.Auth) {
          outcomes.push(decoding.readVarUint(decoder));
        }
      });
      expect(await upgradeOutcome(socket)).toBe('open');
      for (let doc = 0; doc < 160; doc++) socket.send(authFrame(`artifact-${i}-${doc}`));
    }
    await vi.waitFor(() => expect(outcomes).toHaveLength(320), PATIENT);
    expect(outcomes.filter((outcome) => outcome === AUTHENTICATED)).toHaveLength(300);
  });

  /** A bare socket that has joined `address`, as Hocuspocus names it: `document` or `document\0session`. */
  async function joinedSocket(address: string): Promise<WebSocket> {
    const socket = connect({}, `?${CHORD_VERSION_PARAM}=${MIN_DESKTOP_VERSION}`);
    expect(await upgradeOutcome(socket)).toBe('open');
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
    return socket;
  }

  async function roundTrip(socket: WebSocket): Promise<void> {
    const pong = new Promise<void>((resolve) => socket.once('pong', () => resolve()));
    socket.ping();
    await pong;
  }

  it('is dropped when it stops reading and keeps asking for the document', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = openDocument(name);
    try {
      const socket = await joinedSocket(name);
      author.document.getMap('images').set('picture', 'x'.repeat(MIB));
      await vi.waitFor(() => expect(author.provider.unsyncedChanges).toBe(0), PATIENT);
      expect(joinedConnections()).toBe(2);
      socket.pause();
      // 100 MB of answers for a few kilobytes of questions.
      for (let i = 0; i < 100; i++) socket.send(syncRequestFrame(name));
      await vi.waitFor(() => expect(joinedConnections()).toBe(1), PATIENT);
      expect(author.closes()).toBe(0);
    } finally {
      author.destroy();
    }
  });

  it('is dropped when it stops reading and keeps pinging', async () => {
    const socket = await joinedSocket('artifact-a');
    socket.pause();
    // 75 MB of pongs. They are no `message` event, so no rate limit counts them.
    const payload = Buffer.alloc(125);
    for (let batch = 0; batch < 60 && joinedConnections() > 0; batch++) {
      for (let i = 1; i < 10_000; i++) socket.ping(payload);
      await new Promise<void>((resolve) => socket.ping(payload, true, () => resolve()));
    }
    await vi.waitFor(() => expect(joinedConnections()).toBe(0), PATIENT);
  });

  it('gets everything it missed on the same connection when it falls behind and reads again', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = openDocument(name);
    const reader = openDocument(name);
    try {
      await vi.waitFor(() => expect(reader.provider.isSynced).toBe(true), PATIENT);
      reader.raw().pause();
      const images = author.document.getMap('images');
      for (let i = 0; i < 4; i++) images.set(`picture-${i}`, 'x'.repeat(4 * MIB));
      images.set('last', true);
      await vi.waitFor(() => expect(author.provider.unsyncedChanges).toBe(0), PATIENT);
      expect(reader.document.getMap('images').size).toBe(0);
      reader.raw().resume();
      await vi.waitFor(() => expect(reader.document.getMap('images').size).toBe(5), PATIENT);
      expect(reader.closes()).toBe(0);
    } finally {
      author.destroy();
      reader.destroy();
    }
  });

  it('gets no allowance for another address of the document it joined', async () => {
    for (const joined of ['artifact-a\0', 'artifact-a\0session']) {
      const socket = await joinedSocket(joined);
      const gone = closed(socket);
      socket.send(syncFrame('artifact-a', 2 * MIB));
      await gone;
    }
  });

  it('gets no allowance for another address of the document while it still loads', async () => {
    slowDocumentLoads(20_000);
    const socket = connect({}, `?${CHORD_VERSION_PARAM}=${MIN_DESKTOP_VERSION}`);
    await upgradeOutcome(socket);
    const answered = new Promise((resolve) => socket.once('message', resolve));
    socket.send(authFrame('artifact-a\0session'));
    await answered;
    const gone = closed(socket);
    socket.send(syncFrame('artifact-a', 2 * MIB));
    await gone;
  });

  it('stays connected past the sign-in deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const socket = await joinedSocket('artifact-a');
    vi.advanceTimersByTime(120_000);
    await roundTrip(socket);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('is closed for flooding its own document for seconds on end', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const socket = await joinedSocket('artifact-a');
    const gone = closed(socket);
    for (let second = 0; second < 3; second++) {
      for (let i = 0; i < 600; i++) socket.send(queryFrame('artifact-a'));
      await roundTrip(socket);
      vi.advanceTimersByTime(1000);
    }
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.send(queryFrame('artifact-a'));
    await gone;
  });

  it('is closed when it sends frames for a document it has not been let into', async () => {
    const client = openDocument(`artifact-${randomUUID()}`);
    try {
      await vi.waitFor(() => expect(client.provider.isSynced).toBe(true), PATIENT);
      const raw = client.raw();
      const gone = closed(raw);
      raw.send(syncFrame('artifact-other', 2 * MIB));
      await gone;
    } finally {
      client.destroy();
    }
  });
});
