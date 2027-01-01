import { beforeEach, describe, expect, it } from 'vitest';
import {
  agentEventChannel,
  agentSessionsChangedChannel,
  type AgentEventType,
} from '@shared/events/agentEvents';
import { createEventEmitter } from '@shared/ipc/events';
import type { LiveStatusSnapshot } from '@shared/live-session-status';
import { turnStreamChannel, type TurnStreamAction } from '@shared/stream-items';
import { createLiveAgentStatusFeed, type LiveAgentStatusFeed } from './live-agent-status-feed';
import { useLiveWorktreeStatusStore } from './live-worktree-status-store';

const S1 = { sessionId: 's1', workItemId: 'wi-a', worktreeId: 'wt-1' };
const S2 = { sessionId: 's2', workItemId: 'wi-b', worktreeId: 'wt-2' };
const NOTHING: LiveStatusSnapshot = { running: [], pendingInput: [], liveTerminalIds: [] };

/** The app's emitter over a bus in this process: what is emitted reaches the listeners of its topic. */
function createBus() {
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const channelOf = (name: string, topic?: string) => (topic ? `${name}.${topic}` : name);
  const events = createEventEmitter({
    emit: (name, data, topic) => {
      for (const cb of listeners.get(channelOf(name, topic)) ?? []) cb(data);
    },
    on: (name, cb, topic) => {
      const channel = channelOf(name, topic);
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(cb));
      return () => {
        set.delete(cb);
        if (set.size === 0) listeners.delete(channel);
      };
    },
  });
  return { events, openChannels: () => [...listeners.keys()] };
}

/** Main's answers, given one by one, as over IPC. */
function createSnapshotSource() {
  const waiting: {
    resolve: (snapshot: LiveStatusSnapshot) => void;
    reject: (error: Error) => void;
  }[] = [];
  let requests = 0;
  return {
    read: () => {
      requests += 1;
      return new Promise<LiveStatusSnapshot>((resolve, reject) => {
        waiting.push({ resolve, reject });
      });
    },
    answer: async (snapshot: LiveStatusSnapshot) => {
      waiting.shift()!.resolve(snapshot);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    fail: async (message: string) => {
      waiting.shift()!.reject(new Error(message));
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    requests: () => requests,
  };
}

let bus: ReturnType<typeof createBus>;
let main: ReturnType<typeof createSnapshotSource>;
let feed: LiveAgentStatusFeed;

const store = () => useLiveWorktreeStatusStore.getState();

function agentEvent(ref: typeof S1, type: AgentEventType) {
  bus.events.emit(
    agentEventChannel,
    { event: { type, ...ref, timestamp: 0, payload: {} }, appFocused: true },
    ref.workItemId
  );
}

function turnEvent(ref: typeof S1, action: TurnStreamAction) {
  bus.events.emit(
    turnStreamChannel,
    { workItemId: ref.workItemId, sessionId: ref.sessionId, turnId: 't1', action },
    ref.workItemId
  );
}

/** As main announces it (`announce-sessions-changed.ts`): without a topic. */
const sessionsChanged = (workItemId: string) =>
  bus.events.emit(agentSessionsChangedChannel, { workItemId });

beforeEach(() => {
  useLiveWorktreeStatusStore.setState(useLiveWorktreeStatusStore.getInitialState(), true);
  bus = createBus();
  main = createSnapshotSource();
  feed = createLiveAgentStatusFeed({ events: bus.events, readSnapshot: main.read });
});

describe('live agent status feed', () => {
  it('follows every watched work item, and one that appears later', async () => {
    feed.watch(['wi-a']);
    await main.answer(NOTHING);
    feed.watch(['wi-a', 'wi-b']);
    await main.answer({ ...NOTHING, running: [S2] });
    expect(store().streamingSessionIds).toEqual(new Set(['s2']));

    agentEvent(S1, 'notification');
    agentEvent(S2, 'stop');
    expect(store().streamingSessionIds).toEqual(new Set(['s1']));
  });

  it('reads nothing again when the work items are the same', async () => {
    feed.watch(['wi-a', 'wi-b']);
    await main.answer(NOTHING);
    feed.watch(['wi-b', 'wi-a']);
    expect(main.requests()).toBe(1);
  });

  it('ends a session whose process ended without a stop event', async () => {
    feed.watch(['wi-a']);
    await main.answer({ ...NOTHING, running: [S1], pendingInput: [S1] });
    expect(store().streamingSessionIds).toEqual(new Set(['s1']));

    sessionsChanged('wi-a');
    await main.answer(NOTHING);
    expect(store().streamingSessionIds.size).toBe(0);
    expect(store().pendingInputSessionIds.size).toBe(0);
  });

  it('shows a chat as running for its turn, also while the turn streams during the read', async () => {
    feed.watch(['wi-a']);
    await main.answer(NOTHING);

    turnEvent(S1, { type: 'turn_started', agentName: 'Claude', timestamp: 0 });
    turnEvent(S1, { type: 'item_added', item: { kind: 'text', id: 'x', text: 'hi' } });
    await main.answer({ ...NOTHING, running: [S1] });
    expect(store().streamingSessionIds).toEqual(new Set(['s1']));

    turnEvent(S1, { type: 'turn_completed' });
    expect(store().streamingSessionIds.size).toBe(0);
  });

  it('a stop during a read outranks the answer', async () => {
    feed.watch(['wi-a']);
    agentEvent(S1, 'notification');
    agentEvent(S1, 'stop');
    await main.answer({ ...NOTHING, running: [S1], pendingInput: [S1] });
    expect(store().streamingSessionIds.size).toBe(0);
    expect(store().pendingInputSessionIds.size).toBe(0);
  });

  it('a turn completed during a read outranks the answer', async () => {
    feed.watch(['wi-a']);
    turnEvent(S1, { type: 'turn_completed' });
    await main.answer({ ...NOTHING, running: [S1] });
    expect(store().streamingSessionIds.size).toBe(0);
  });

  it('events of one read do not outrank the next one', async () => {
    feed.watch(['wi-a']);
    agentEvent(S1, 'notification');
    await main.answer(NOTHING);
    expect(store().streamingSessionIds).toEqual(new Set(['s1']));

    sessionsChanged('wi-a');
    await main.answer(NOTHING);
    expect(store().streamingSessionIds.size).toBe(0);
  });

  it('reads again after changes that arrive during a read, once for all of them', async () => {
    feed.watch(['wi-a']);
    sessionsChanged('wi-a');
    sessionsChanged('wi-a');
    expect(main.requests()).toBe(1);
    await main.answer({ ...NOTHING, running: [S1] });
    expect(main.requests()).toBe(2);
    await main.answer(NOTHING);
    expect(main.requests()).toBe(2);
    expect(store().streamingSessionIds.size).toBe(0);
  });

  it('reads nothing for a work item it does not follow', async () => {
    feed.watch(['wi-a']);
    await main.answer(NOTHING);
    sessionsChanged('wi-b');
    expect(main.requests()).toBe(1);
  });

  it('says why a read failed until one succeeds', async () => {
    feed.watch(['wi-a']);
    await main.fail('main is gone');
    expect(store().snapshotError).toBe('main is gone');
    sessionsChanged('wi-a');
    await main.answer(NOTHING);
    expect(store().snapshotError).toBeNull();
  });

  it('stops listening to a work item that is gone, and to all when disposed', async () => {
    feed.watch(['wi-a', 'wi-b']);
    feed.watch(['wi-b']);
    expect(bus.openChannels().filter((channel) => channel.endsWith('.wi-a'))).toEqual([]);

    feed.dispose();
    expect(bus.openChannels()).toEqual([]);
    await main.answer({ ...NOTHING, running: [S2] });
    expect(store().streamingSessionIds.size).toBe(0);
    expect(main.requests()).toBe(1);
  });
});
