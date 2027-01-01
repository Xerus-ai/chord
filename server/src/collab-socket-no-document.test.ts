import { CHORD_VERSION_PARAM, MIN_DESKTOP_VERSION } from '@chord/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { closed, upgradeOutcome } from './test-collab-client.js';
import {
  closeDocument,
  connect,
  joinDocument,
  joinedConnections,
  startCollab,
  stopCollab,
} from './test-collab-server.js';

/**
 * A collab socket whose documents have all been closed (devstation-8ou1),
 * against the real server: how long it may stay, and what it may keep.
 */
vi.setConfig({ testTimeout: 30_000 });
const PATIENT = { timeout: 20_000 };

beforeEach(() => startCollab({ DEV_MODE: 'true' }));
afterEach(stopCollab);

async function joinedSocket(documentName: string): Promise<WebSocket> {
  const socket = connect({}, `?${CHORD_VERSION_PARAM}=${MIN_DESKTOP_VERSION}`);
  expect(await upgradeOutcome(socket)).toBe('open');
  await joinDocument(socket, documentName);
  return socket;
}

async function roundTrip(socket: WebSocket): Promise<void> {
  const pong = new Promise<void>((resolve) => socket.once('pong', () => resolve()));
  socket.ping();
  await pong;
}

describe('a collab socket whose documents were closed', () => {
  // The bug: a socket left without a document kept what it had not read for as long as it was open.
  it('is closed a minute after its last document closed, and not while one is open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const socket = await joinedSocket('artifact-a');
    await joinDocument(socket, 'artifact-b');
    closeDocument('artifact-b');
    await vi.waitFor(() => expect(joinedConnections()).toBe(1), PATIENT);
    vi.advanceTimersByTime(120_000);
    await roundTrip(socket);
    expect(socket.readyState).toBe(WebSocket.OPEN);

    const gone = closed(socket);
    closeDocument('artifact-a');
    vi.advanceTimersByTime(59_000);
    // A server that closed it early sends no answer.
    await roundTrip(socket);
    expect(socket.readyState).toBe(WebSocket.OPEN);
    vi.advanceTimersByTime(1_000);
    await gone;
  });

  it('may open another document within that minute, and then stays', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const socket = await joinedSocket('artifact-b');
    closeDocument('artifact-b');
    await joinDocument(socket, 'artifact-a');
    vi.advanceTimersByTime(120_000);
    await roundTrip(socket);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('leaves no deadline behind when it closes with its document open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const warned = vi.spyOn(console, 'warn');
    const socket = await joinedSocket('artifact-a');
    socket.terminate();
    await vi.waitFor(() => expect(joinedConnections()).toBe(0), PATIENT);
    vi.advanceTimersByTime(120_000);
    expect(warned).not.toHaveBeenCalledWith(expect.stringContaining('closing a socket'));
    warned.mockRestore();
  });
});
