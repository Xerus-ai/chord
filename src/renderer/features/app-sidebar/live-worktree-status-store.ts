import { create } from 'zustand';
import type { AgentEvent } from '@shared/events/agentEvents';
import type { LiveStatusSnapshot } from '@shared/live-session-status';
import type { TurnStreamEvent } from '@shared/stream-items';
import {
  applyAgentEvent,
  applySnapshot,
  applyTurnStreamEvent,
  createInitialLiveWorktreeStatusState,
  type LiveWorktreeStatusState,
  type TouchedSessions,
} from './live-worktree-status-reducer';

/**
 * Cross-cutting client state (T0.7): which agent sessions/worktrees/work items
 * are live right now, and which sessions are waiting on the user. One store
 * for the whole app so the sidebar and any tab descriptor read the same truth
 * without each mounting its own IPC subscription — only
 * `live-agent-status-feed.ts`, hosted by `LiveAgentStatusHost`, writes to it.
 */
interface LiveWorktreeStatusStore extends LiveWorktreeStatusState {
  /** Why main's last snapshot could not be read; null once one was. */
  snapshotError: string | null;
  applyAgentEvent: (
    event: Pick<AgentEvent, 'type' | 'workItemId' | 'sessionId' | 'worktreeId' | 'payload'>
  ) => void;
  applySnapshot: (snapshot: LiveStatusSnapshot, touched: TouchedSessions) => void;
  failSnapshot: (message: string) => void;
  applyTurnStreamEvent: (event: Pick<TurnStreamEvent, 'sessionId' | 'action'>) => void;
}

export const useLiveWorktreeStatusStore = create<LiveWorktreeStatusStore>()((set, get) => ({
  ...createInitialLiveWorktreeStatusState(),
  snapshotError: null,

  applyAgentEvent: (event) => {
    const next = applyAgentEvent(get(), event);
    if (next !== get()) set(next);
  },

  applySnapshot: (snapshot, touched) => {
    const next = applySnapshot(get(), snapshot, touched);
    if (next !== get()) set(next);
    if (get().snapshotError !== null) set({ snapshotError: null });
  },

  failSnapshot: (message) => set({ snapshotError: message }),

  applyTurnStreamEvent: (event) => {
    const next = applyTurnStreamEvent(get(), event);
    if (next !== get()) set(next);
  },
}));

/**
 * Read-only view for consumers (sidebar rows, tab descriptors). Does not
 * subscribe to IPC itself — `LiveAgentStatusHost` owns the one subscription,
 * for every local work item. Calling this from many places is safe and cheap: it's a plain
 * Zustand selector, not a new listener.
 */
export function useLiveWorktreeStatus() {
  const streamingSessionIds = useLiveWorktreeStatusStore((s) => s.streamingSessionIds);
  const streamingWorktreeIds = useLiveWorktreeStatusStore((s) => s.streamingWorktreeIds);
  const runningWorkItemIds = useLiveWorktreeStatusStore((s) => s.runningWorkItemIds);
  const pendingInputSessionIds = useLiveWorktreeStatusStore((s) => s.pendingInputSessionIds);

  return {
    runningWorkItemIds,
    isSessionStreaming: (sessionId: string) => streamingSessionIds.has(sessionId),
    isWorktreeStreaming: (worktreeId: string) => streamingWorktreeIds.has(worktreeId),
    hasPendingInput: (sessionId: string) => pendingInputSessionIds.has(sessionId),
  };
}
