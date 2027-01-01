import type { LiveSessionRef, LiveStatusSnapshot } from '@shared/live-session-status';
import type { ActiveSession } from '@main/core/work-items/active-sessions';
import { resolveSessionWorktreeRow } from '@main/core/worktrees/worktree-lookup';
import { collectPendingInputSessions } from './pending-input-sessions';

function toSessionRef({ sessionId, workItemId }: ActiveSession): LiveSessionRef {
  return { sessionId, workItemId, worktreeId: resolveSessionWorktreeRow(sessionId).id };
}

/**
 * What the live sessions are doing, read at one moment. A structured chat
 * outlives its turns, so it runs only during one; a PTY chat does not report
 * its turns here, so it counts while its process lives. A terminal is a shell
 * the user drives (see `selectRunningWorkItemIds`): only that it is alive.
 */
export function collectLiveSessionStatus(active: readonly ActiveSession[]): LiveStatusSnapshot {
  return {
    running: active
      .filter((s) => s.kind === 'chat' && (!s.bridge || s.bridge.hasTurnInFlight()))
      .map(toSessionRef),
    pendingInput: collectPendingInputSessions(active),
    liveTerminalIds: active.filter((s) => s.kind === 'terminal').map((s) => s.sessionId),
  };
}
