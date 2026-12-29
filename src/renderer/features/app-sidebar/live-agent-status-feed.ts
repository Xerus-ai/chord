import {
  agentEventChannel,
  agentSessionsChangedChannel,
  type AgentEventEnvelope,
} from '@shared/events/agentEvents';
import type { createEventEmitter } from '@shared/ipc/events';
import type { LiveStatusSnapshot } from '@shared/live-session-status';
import { turnStreamChannel, type TurnStreamEvent } from '@shared/stream-items';
import type { TouchedSessions } from './live-worktree-status-reducer';
import { useLiveWorktreeStatusStore } from './live-worktree-status-store';

export interface LiveAgentStatusFeed {
  /** The work items to follow from now on, in place of the earlier ones. */
  watch: (workItemIds: readonly string[]) => void;
  dispose: () => void;
}

/**
 * The one writer of `useLiveWorktreeStatusStore`: main's agent events, turn
 * streams and session changes for every watched work item, on top of a snapshot.
 *
 * The snapshot is read again whenever events alone cannot tell: the work items
 * changed (what the new ones sent before is lost), a process started or ended
 * (it sends no stop event), or a chat not known to run started a turn. One read
 * at a time; a change during a read is followed by another read.
 */
export function createLiveAgentStatusFeed({
  events,
  readSnapshot,
}: {
  events: Pick<ReturnType<typeof createEventEmitter>, 'on'>;
  readSnapshot: () => Promise<LiveStatusSnapshot>;
}): LiveAgentStatusFeed {
  const listeners = new Map<string, () => void>();
  /** The sessions live events spoke for since the current read began. */
  let touched: TouchedSessions = { running: new Set(), pendingInput: new Set() };
  let isReading = false;
  let isStale = false;
  let isDisposed = false;

  async function refresh(): Promise<void> {
    if (isReading) {
      isStale = true;
      return;
    }
    isReading = true;
    do {
      isStale = false;
      touched = { running: new Set(), pendingInput: new Set() };
      try {
        const snapshot = await readSnapshot();
        if (isDisposed) return;
        useLiveWorktreeStatusStore.getState().applySnapshot(snapshot, touched);
      } catch (error) {
        if (isDisposed) return;
        useLiveWorktreeStatusStore
          .getState()
          .failSnapshot(error instanceof Error ? error.message : String(error));
      }
    } while (isStale);
    isReading = false;
  }

  function handleAgentEvent({ event }: AgentEventEnvelope): void {
    touched.running.add(event.sessionId);
    touched.pendingInput.add(event.sessionId);
    useLiveWorktreeStatusStore.getState().applyAgentEvent(event);
  }

  function handleTurnStreamEvent(event: TurnStreamEvent): void {
    const { sessionId, action } = event;
    if (!sessionId) return;
    touched.pendingInput.add(sessionId);
    if (action.type === 'turn_completed') touched.running.add(sessionId);
    const store = useLiveWorktreeStatusStore.getState();
    store.applyTurnStreamEvent(event);
    if (action.type === 'turn_started' && !store.streamingSessionIds.has(sessionId)) {
      void refresh();
    }
  }

  function listen(workItemId: string): () => void {
    const offs = [
      events.on(agentEventChannel, handleAgentEvent, workItemId),
      events.on(turnStreamChannel, handleTurnStreamEvent, workItemId),
    ];
    return () => offs.forEach((off) => off());
  }

  // Sent without a topic, so one listener hears every work item's.
  const stopSessionsChanged = events.on(agentSessionsChangedChannel, ({ workItemId }) => {
    if (listeners.has(workItemId)) void refresh();
  });

  return {
    watch: (workItemIds) => {
      const next = new Set(workItemIds);
      let hasChanged = false;
      for (const [id, stop] of listeners) {
        if (next.has(id)) continue;
        stop();
        listeners.delete(id);
        hasChanged = true;
      }
      for (const id of next) {
        if (listeners.has(id)) continue;
        listeners.set(id, listen(id));
        hasChanged = true;
      }
      if (hasChanged) void refresh();
    },
    dispose: () => {
      isDisposed = true;
      stopSessionsChanged();
      for (const stop of listeners.values()) stop();
      listeners.clear();
    },
  };
}
