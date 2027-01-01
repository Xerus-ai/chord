import { randomUUID } from 'node:crypto';
import { CHORD_VERSION_PARAM, MIN_DESKTOP_VERSION } from '@chord/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authFrame, queryFrame, syncRequestFrame, upgradeOutcome } from './test-collab-client.js';
import {
  connect,
  heldMemory,
  joinDocument,
  joinedConnections,
  openDocument,
  openDocuments,
  startCollab,
  stopCollab,
} from './test-collab-server.js';

/**
 * What waits for a collab client to read it (devstation-tv8n.267), against the
 * real server. The bugs these catch: a limit that counts bytes alone, so that
 * empty answers cost gigabytes before it is reached, and one that counts the
 * document itself, so that a large document never finishes loading.
 */
const MIB = 1024 * 1024;
vi.setConfig({ testTimeout: 30_000 });
const PATIENT = { timeout: 20_000 };

beforeEach(() => startCollab({ DEV_MODE: 'true' }));
afterEach(stopCollab);

async function joinedSocket(documentName: string) {
  const socket = connect({}, `?${CHORD_VERSION_PARAM}=${MIN_DESKTOP_VERSION}`);
  expect(await upgradeOutcome(socket)).toBe('open');
  await joinDocument(socket, documentName);
  return socket;
}

/** Buffer bytes something still holds; freed ones leave the count a moment after collection. */
async function settledBuffers(): Promise<number> {
  let last = Infinity;
  for (let held = heldMemory().arrayBuffers; last - held > MIB; held = heldMemory().arrayBuffers) {
    last = held;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return heldMemory().arrayBuffers;
}

/** An author whose document is 48 MiB, more than the server lets pile up for a client. */
async function openLargeDocument(name: string) {
  const author = openDocument(name);
  await vi.waitFor(() => expect(author.provider.isSynced).toBe(true), PATIENT);
  for (let i = 0; i < 6; i++) {
    author.document.getMap('images').set(`picture-${i}`, 'x'.repeat(8 * MIB));
    await vi.waitFor(() => expect(author.provider.unsyncedChanges).toBe(0), PATIENT);
  }
  return author;
}

describe('a collab client that is behind on reading', () => {
  it('is dropped for empty pings before their answers take much memory', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = openDocument(name);
    await vi.waitFor(() => expect(author.provider.isSynced).toBe(true), PATIENT);
    author.document.getMap('images').set('picture', 'x'.repeat(12 * MIB));
    await vi.waitFor(() => expect(author.provider.unsyncedChanges).toBe(0), PATIENT);
    const socket = await joinedSocket(name);
    author.destroy();
    await vi.waitFor(() => expect(joinedConnections()).toBe(1), PATIENT);
    const before = heldMemory().heapUsed;
    let most = 0;
    socket.pause();
    // Fills the kernel's buffers, which may have room for every answer to come.
    socket.send(syncRequestFrame(name));
    for (let batch = 0; batch < 200 && joinedConnections() > 0 && most < 80 * MIB; batch++) {
      for (let i = 1; i < 50_000; i++) socket.ping();
      await new Promise<void>((resolve) => socket.ping('', true, () => resolve()));
      if (batch % 10 === 9) most = Math.max(most, heldMemory().heapUsed - before);
    }
    await vi.waitFor(() => expect(joinedConnections()).toBe(0), PATIENT);
    expect(most).toBeLessThan(80 * MIB);
  }, 90_000);

  it('does not keep the network chunk that each of its pings arrived in', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = openDocument(name);
    try {
      await vi.waitFor(() => expect(author.provider.isSynced).toBe(true), PATIENT);
      author.document.getMap('images').set('picture', 'x'.repeat(12 * MIB));
      await vi.waitFor(() => expect(author.provider.unsyncedChanges).toBe(0), PATIENT);
      const socket = await joinedSocket(name);
      socket.pause();
      // Fills the kernel's buffers, so that every answer after it waits in the server.
      socket.send(syncRequestFrame(name));
      const before = heldMemory().arrayBuffers;
      // One byte to answer in each 64 KB that arrives; a pong gets no answer.
      const padding = Buffer.alloc(125);
      for (let i = 0; i < 1000; i++) {
        socket.ping('x');
        for (let j = 1; j < 500; j++) socket.pong(padding);
        await new Promise<void>((resolve) => socket.pong(padding, true, () => resolve()));
      }
      expect(joinedConnections()).toBe(2);
      // Freed buffers leave the count a moment after they are collected.
      await vi.waitFor(
        () => expect(heldMemory().arrayBuffers - before).toBeLessThan(25 * MIB),
        PATIENT
      );
    } finally {
      author.destroy();
    }
  });

  it('does not keep a block of shared memory for each small answer', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = openDocument(name);
    await vi.waitFor(() => expect(author.provider.isSynced).toBe(true), PATIENT);
    author.document.getMap('images').set('picture', 'x'.repeat(12 * MIB));
    await vi.waitFor(() => expect(author.provider.unsyncedChanges).toBe(0), PATIENT);
    // Each message finds the clock 10 ms on, so the limit on messages per second stays far.
    let clock = Date.now();
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 10));
    try {
      const socket = await joinedSocket(name);
      author.destroy();
      await vi.waitFor(() => expect(joinedConnections()).toBe(1), PATIENT);
      let answers = 0;
      socket.on('pong', () => (answers += 1));
      const before = await settledBuffers();
      socket.pause();
      // Fills the kernel's buffers, so that every answer after it waits in the server.
      socket.send(syncRequestFrame(name));
      // Joined from two pieces, each message takes half a block of Node's shared
      // buffer memory: the answer to the next ping starts in a block of its own.
      const message = Buffer.concat([queryFrame(name)], 4088);
      for (let i = 0; i < 10_000; i++) {
        for (let half = 0; half < 2; half++) {
          socket.send(message.subarray(0, 2000), { fin: false });
          socket.send(message.subarray(2000));
        }
        socket.ping();
      }
      // Opened once the server has read everything before it.
      expect(openDocuments()).toBe(1);
      socket.send(authFrame(`artifact-${randomUUID()}`));
      await vi.waitFor(() => expect(openDocuments()).toBe(2), PATIENT);
      expect((await settledBuffers()) - before).toBeLessThan(40 * MIB);
      expect(answers).toBe(0);
      socket.resume();
      await vi.waitFor(() => expect(answers).toBe(10_000), PATIENT);
    } finally {
      now.mockRestore();
      author.destroy();
    }
  });

  it('gets its pings answered while it reads, however many it sends', async () => {
    const socket = await joinedSocket('artifact-a');
    let pongs = 0;
    socket.on('pong', () => (pongs += 1));
    for (let sent = 10_000; sent <= 200_000; sent += 10_000) {
      for (let i = 0; i < 10_000; i++) socket.ping();
      await vi.waitFor(() => expect(pongs).toBe(sent), PATIENT);
    }
    expect(joinedConnections()).toBe(1);
  });

  it('gets back what it sent in a ping', async () => {
    const socket = await joinedSocket('artifact-a');
    const answer = new Promise<string>((resolve) =>
      socket.once('pong', (payload) => resolve(payload.toString()))
    );
    socket.ping('still there?');
    expect(await answer).toBe('still there?');
  });

  it('stays connected while it reads, however many messages it is sent', async () => {
    // Moves past the limit on what a client may send per second.
    vi.useFakeTimers({ toFake: ['Date'] });
    const socket = await joinedSocket('artifact-a');
    let received = 0;
    socket.on('message', () => (received += 1));
    while (received < 100_000) {
      const before = received;
      for (let i = 0; i < 400; i++) socket.send(syncRequestFrame('artifact-a'));
      // Each request draws two messages.
      await vi.waitFor(() => expect(received).toBeGreaterThanOrEqual(before + 800), {
        timeout: 5000,
        interval: 5,
      });
      vi.advanceTimersByTime(2000);
    }
    expect(joinedConnections()).toBe(1);
  });

  it('loads a document larger than the limit on one connection', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = await openLargeDocument(name);
    const reader = openDocument(name);
    try {
      await vi.waitFor(() => expect(reader.document.getMap('images').size).toBe(6), PATIENT);
      expect(reader.closes()).toBe(0);
    } finally {
      author.destroy();
      reader.destroy();
    }
  });

  it('is dropped when it keeps asking for a document larger than the limit', async () => {
    const name = `artifact-${randomUUID()}`;
    const author = await openLargeDocument(name);
    try {
      const socket = await joinedSocket(name);
      expect(joinedConnections()).toBe(2);
      socket.pause();
      for (let i = 0; i < 5; i++) socket.send(syncRequestFrame(name));
      await vi.waitFor(() => expect(joinedConnections()).toBe(1), PATIENT);
    } finally {
      author.destroy();
    }
  });
});
