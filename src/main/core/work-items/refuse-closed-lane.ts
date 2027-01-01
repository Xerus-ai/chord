import { eq } from 'drizzle-orm';
import { announceSessionsChanged } from '@main/core/agent-sessions/announce-sessions-changed';
import { isLaneClosed, LaneClosedError } from '@main/core/worktrees/lane-removal';
import { resolveSessionWorktreeRow } from '@main/core/worktrees/worktree-lookup';
import { db } from '@main/db/client';
import { agentSessions } from '@main/db/schema-work-items';

/**
 * Every start passes through here on entry, and an agent's again after the slow
 * reads of its launch: a caller that read the lane before its removal began, or
 * a launch the removal overtook, must not put a process in the folder that is
 * going away. A launch waiting on the approval question is checked once more in
 * lane-agent-start.ts; one past that is waited for by stop-checkout-sessions.ts.
 */
export function refuseInClosedLane(sessionId: string): void {
  if (!isLaneClosed(resolveSessionWorktreeRow(sessionId))) return;
  suspendRefusedSession(sessionId);
  throw new LaneClosedError();
}

/**
 * The session reads as stopped, since nothing runs, and the renderer is told:
 * the send that asked for the start had announced it as active. The refusal
 * leaves lastActiveAt alone: it is not a use of the session.
 */
export function suspendRefusedSession(sessionId: string): void {
  const row = db
    .update(agentSessions)
    .set({ status: 'suspended' })
    .where(eq(agentSessions.id, sessionId))
    .returning({ workItemId: agentSessions.workItemId })
    .get();
  if (row) announceSessionsChanged(row.workItemId);
}
