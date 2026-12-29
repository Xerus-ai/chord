import { describe, expect, it } from 'vitest';
import type { NotificationType } from '@shared/events/agentEvents';
import type { LiveStatusSnapshot } from '@shared/live-session-status';
import type { StreamItem, TurnStreamAction } from '@shared/stream-items';
import {
  applyAgentEvent,
  applySnapshot,
  applyTurnStreamEvent,
  createInitialLiveWorktreeStatusState,
  type LiveWorktreeStatusState,
} from './live-worktree-status-reducer';

function notification(ref: { sessionId: string; workItemId: string; worktreeId: string }) {
  return { type: 'notification' as const, payload: {}, ...ref };
}

function stop(ref: { sessionId: string; workItemId: string; worktreeId: string }) {
  return { type: 'stop' as const, payload: {}, ...ref };
}

function snapshot(parts: Partial<LiveStatusSnapshot> = {}): LiveStatusSnapshot {
  return { running: [], pendingInput: [], liveTerminalIds: [], ...parts };
}

/** No live event spoke for a session while the snapshot was being read. */
const UNTOUCHED = { running: new Set<string>(), pendingInput: new Set<string>() };

const S1 = { sessionId: 's1', workItemId: 'wi-a', worktreeId: 'wt-1' };
const S2 = { sessionId: 's2', workItemId: 'wi-a', worktreeId: 'wt-2' };

describe('applyAgentEvent', () => {
  it('notification marks the session, worktree, and work item as live', () => {
    const state = applyAgentEvent(createInitialLiveWorktreeStatusState(), notification(S1));
    expect(state.streamingSessionIds).toEqual(new Set(['s1']));
    expect(state.streamingWorktreeIds).toEqual(new Set(['wt-1']));
    expect(state.runningWorkItemIds).toEqual(new Set(['wi-a']));
  });

  it('notification then stop clears the session, its worktree, and its work item', () => {
    let state = createInitialLiveWorktreeStatusState();
    state = applyAgentEvent(state, notification(S1));
    state = applyAgentEvent(state, stop(S1));
    expect(state.streamingSessionIds.size).toBe(0);
    expect(state.streamingWorktreeIds.size).toBe(0);
    expect(state.runningWorkItemIds.size).toBe(0);
    expect(state.stoppedSessionIds).toEqual(new Set(['s1']));
  });

  it('events with no workItemId (classifier path) are ignored', () => {
    const initial = createInitialLiveWorktreeStatusState();
    const state = applyAgentEvent(initial, {
      type: 'notification',
      sessionId: 's1',
      worktreeId: 'wt-1',
      workItemId: undefined,
      payload: {},
    });
    expect(state).toBe(initial);
  });

  it('stopping one of two worktrees on a work item leaves the other streaming and the item running', () => {
    let state = createInitialLiveWorktreeStatusState();
    state = applyAgentEvent(state, notification(S1));
    state = applyAgentEvent(state, notification(S2));

    state = applyAgentEvent(state, stop(S1));

    expect(state.streamingSessionIds).toEqual(new Set(['s2']));
    expect(state.streamingWorktreeIds).toEqual(new Set(['wt-2']));
    expect(state.streamingWorktreeIds.has('wt-1')).toBe(false);
    // The work item still has a live session (s2), so it's still running.
    expect(state.runningWorkItemIds).toEqual(new Set(['wi-a']));
  });

  it('notification after a stop on the same session revives it', () => {
    let state = createInitialLiveWorktreeStatusState();
    state = applyAgentEvent(state, notification(S1));
    state = applyAgentEvent(state, stop(S1));
    state = applyAgentEvent(state, notification(S1));

    expect(state.streamingSessionIds).toEqual(new Set(['s1']));
    expect(state.stoppedSessionIds.has('s1')).toBe(false);
  });

  it('returns the same reference when an event is a no-op', () => {
    const state: LiveWorktreeStatusState = applyAgentEvent(
      createInitialLiveWorktreeStatusState(),
      notification(S1)
    );
    const next = applyAgentEvent(state, notification(S1));
    expect(next).toBe(state);
  });
});

function prompt(
  ref: { sessionId: string; workItemId: string; worktreeId: string },
  notificationType: NotificationType
) {
  return { type: 'notification' as const, payload: { notificationType }, ...ref };
}

function permission(id: string, resolved?: boolean): StreamItem {
  return {
    kind: 'permission',
    id,
    requestId: `req-${id}`,
    name: 'Bash',
    title: 'Bash',
    options: [],
    resolved,
  };
}

function plan(id: string, status: 'pending' | 'approved' | 'expired'): StreamItem {
  return {
    kind: 'plan_approval',
    id,
    artifactId: 'a',
    title: 'Plan',
    overview: '',
    steps: [],
    status,
  };
}

function turn(sessionId: string | undefined, action: TurnStreamAction) {
  return { sessionId, action };
}

describe('pending input', () => {
  it('a hook permission prompt marks the session pending until a later notification', () => {
    let state = applyAgentEvent(
      createInitialLiveWorktreeStatusState(),
      prompt(S1, 'permission_prompt')
    );
    expect(state.pendingInputSessionIds).toEqual(new Set(['s1']));
    expect(state.streamingSessionIds).toEqual(new Set(['s1']));

    state = applyAgentEvent(state, notification(S1));
    expect(state.pendingInputSessionIds.size).toBe(0);
  });

  it('stop clears a pending hook prompt', () => {
    let state = applyAgentEvent(
      createInitialLiveWorktreeStatusState(),
      prompt(S1, 'elicitation_dialog')
    );
    state = applyAgentEvent(state, stop(S1));
    expect(state.pendingInputSessionIds.size).toBe(0);
  });

  it('a permission item sets pending and resolving it clears', () => {
    let state = applyTurnStreamEvent(
      createInitialLiveWorktreeStatusState(),
      turn('s1', { type: 'item_added', item: permission('p1') })
    );
    expect(state.pendingInputSessionIds).toEqual(new Set(['s1']));

    state = applyTurnStreamEvent(
      state,
      turn('s1', { type: 'item_updated', itemId: 'p1', item: permission('p1', true) })
    );
    expect(state.pendingInputSessionIds.size).toBe(0);
  });

  it('stays pending while any of several requests is unresolved', () => {
    let state = applyTurnStreamEvent(
      createInitialLiveWorktreeStatusState(),
      turn('s1', {
        type: 'items_batch',
        actions: [
          { type: 'item_added', item: permission('p1') },
          { type: 'item_added', item: plan('plan1', 'pending') },
        ],
      })
    );
    state = applyTurnStreamEvent(
      state,
      turn('s1', { type: 'item_updated', itemId: 'p1', item: permission('p1', true) })
    );
    expect(state.pendingInputSessionIds).toEqual(new Set(['s1']));

    state = applyTurnStreamEvent(
      state,
      turn('s1', { type: 'item_updated', itemId: 'plan1', item: plan('plan1', 'expired') })
    );
    expect(state.pendingInputSessionIds.size).toBe(0);
  });

  it('turn completion clears only that session', () => {
    let state = createInitialLiveWorktreeStatusState();
    state = applyTurnStreamEvent(state, turn('s1', { type: 'item_added', item: permission('p1') }));
    state = applyTurnStreamEvent(state, turn('s2', { type: 'item_added', item: permission('p2') }));
    state = applyTurnStreamEvent(state, turn('s1', { type: 'turn_completed' }));
    expect(state.pendingInputSessionIds).toEqual(new Set(['s2']));
  });

  it('ignores events without a session', () => {
    const initial = createInitialLiveWorktreeStatusState();
    expect(
      applyTurnStreamEvent(initial, turn(undefined, { type: 'item_added', item: permission('p1') }))
    ).toBe(initial);
  });
});

describe('applySnapshot', () => {
  const initial = createInitialLiveWorktreeStatusState();

  it('fills an empty store with what main has running and waiting', () => {
    const state = applySnapshot(
      initial,
      snapshot({ running: [S1, S2], pendingInput: [S1] }),
      UNTOUCHED
    );
    expect(state.streamingSessionIds).toEqual(new Set(['s1', 's2']));
    expect(state.streamingWorktreeIds).toEqual(new Set(['wt-1', 'wt-2']));
    expect(state.runningWorkItemIds).toEqual(new Set(['wi-a']));
    expect(state.pendingInputSessionIds).toEqual(new Set(['s1']));
  });

  it('ends a running session a later snapshot no longer lists', () => {
    const before = applySnapshot(initial, snapshot({ running: [S1, S2] }), UNTOUCHED);
    const after = applySnapshot(before, snapshot({ running: [S2] }), UNTOUCHED);
    expect(after.streamingSessionIds).toEqual(new Set(['s2']));
    expect(after.streamingWorktreeIds).toEqual(new Set(['wt-2']));
  });

  it('keeps a session that started while the snapshot was being read', () => {
    const state = applyAgentEvent(initial, notification(S1));
    const after = applySnapshot(state, snapshot(), {
      running: new Set(['s1']),
      pendingInput: new Set(['s1']),
    });
    expect(after.streamingSessionIds).toEqual(new Set(['s1']));
  });

  it('does not bring back a turn that completed while the snapshot was being read', () => {
    const running = applySnapshot(initial, snapshot({ running: [S1] }), UNTOUCHED);
    const completed = applyTurnStreamEvent(running, turn('s1', { type: 'turn_completed' }));
    const after = applySnapshot(completed, snapshot({ running: [S1] }), {
      running: new Set(['s1']),
      pendingInput: new Set(['s1']),
    });
    expect(after.streamingSessionIds.size).toBe(0);
  });

  it('leaves a PTY chat stopped by its hook idle although its process is still listed', () => {
    let state = applyAgentEvent(initial, notification(S1));
    state = applyAgentEvent(state, stop(S1));
    const after = applySnapshot(state, snapshot({ running: [S1] }), UNTOUCHED);
    expect(after.streamingSessionIds.size).toBe(0);
  });

  it('shows a stopped PTY chat as running again once a new process took over', () => {
    let state = applyAgentEvent(initial, notification(S1));
    state = applyAgentEvent(state, stop(S1));
    state = applySnapshot(state, snapshot(), UNTOUCHED);
    state = applySnapshot(state, snapshot({ running: [S1] }), UNTOUCHED);
    expect(state.streamingSessionIds).toEqual(new Set(['s1']));
  });

  it('keeps a working terminal agent while its process lives and ends it after', () => {
    const state = applyAgentEvent(initial, notification(S1));
    const alive = applySnapshot(state, snapshot({ liveTerminalIds: ['s1'] }), UNTOUCHED);
    expect(alive.streamingSessionIds).toEqual(new Set(['s1']));
    const gone = applySnapshot(alive, snapshot(), UNTOUCHED);
    expect(gone.streamingSessionIds.size).toBe(0);
  });

  it('clears a request main no longer lists', () => {
    const state = applyTurnStreamEvent(
      initial,
      turn('s1', { type: 'item_added', item: permission('p1') })
    );
    const after = applySnapshot(state, snapshot(), UNTOUCHED);
    expect(after.pendingInputSessionIds.size).toBe(0);
  });

  it('keeps the answer or the question the live stream gave while the snapshot was being read', () => {
    const asked = applyTurnStreamEvent(
      initial,
      turn('s1', { type: 'item_added', item: permission('p1') })
    );
    const touched = { running: new Set<string>(), pendingInput: new Set(['s1']) };
    expect(applySnapshot(asked, snapshot(), touched).pendingInputSessionIds).toEqual(
      new Set(['s1'])
    );
    const answered = applyTurnStreamEvent(
      asked,
      turn('s1', { type: 'item_updated', itemId: 'p1', item: permission('p1', true) })
    );
    const after = applySnapshot(answered, snapshot({ pendingInput: [S1] }), touched);
    expect(after.pendingInputSessionIds.size).toBe(0);
  });

  it('a listed request the stream already knows is cleared by its own answer', () => {
    let state = applyTurnStreamEvent(
      initial,
      turn('s1', { type: 'item_added', item: permission('p1') })
    );
    state = applySnapshot(state, snapshot({ pendingInput: [S1] }), UNTOUCHED);
    state = applyTurnStreamEvent(
      state,
      turn('s1', { type: 'item_updated', itemId: 'p1', item: permission('p1', true) })
    );
    expect(state.pendingInputSessionIds.size).toBe(0);
  });

  it('a request known only from the snapshot goes with the next live event', () => {
    const seeded = applySnapshot(initial, snapshot({ pendingInput: [S1] }), UNTOUCHED);
    const streamed = applyTurnStreamEvent(
      seeded,
      turn('s1', { type: 'item_added', item: { kind: 'text', id: 't', text: 'hi' } })
    );
    expect(streamed.pendingInputSessionIds.size).toBe(0);
    const hooked = applyAgentEvent(seeded, prompt(S1, 'idle_prompt'));
    expect(hooked.pendingInputSessionIds.size).toBe(0);
    const prompted = applyAgentEvent(seeded, prompt(S1, 'permission_prompt'));
    expect(prompted.pendingInputSessionIds).toEqual(new Set(['s1']));
  });

  it('returns the same state when the snapshot changes nothing, so no reader re-renders', () => {
    const full = snapshot({ running: [S1], pendingInput: [S1] });
    const state = applySnapshot(initial, full, UNTOUCHED);
    expect(applySnapshot(state, full, UNTOUCHED)).toBe(state);
  });
});

it('a completed turn ends the running state of its session only', () => {
  const both = applySnapshot(
    createInitialLiveWorktreeStatusState(),
    snapshot({ running: [S1, S2] }),
    UNTOUCHED
  );
  const after = applyTurnStreamEvent(both, turn('s1', { type: 'turn_completed' }));
  expect(after.streamingSessionIds).toEqual(new Set(['s2']));
});
