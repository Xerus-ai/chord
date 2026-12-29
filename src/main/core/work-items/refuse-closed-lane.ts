import { eq } from 'drizzle-orm';
import { isLaneClosed, LaneClosedError } from '@main/core/worktrees/lane-removal';
import { resolveSessionWorktreeRow } from '@main/core/worktrees/worktree-lookup';
import { db } from '@main/db/client';
import { agentSessions } from '@main/db/schema-work-items';

/**
 * Every start passes through here, on entry and again right before its process
 * is spawned: a caller that read the lane before its removal began, or a launch
 * the removal overtook, must not put a process in the folder that is going away.
 */
export function refuseInClosedLane(sessionId: string): void {
  if (!isLaneClosed(resolveSessionWorktreeRow(sessionId))) return;
  suspendRefusedSession(sessionId);
  throw new LaneClosedError();
}

/**
 * The session reads as stopped, since nothing runs, but not as just used: the
 * refusal must not make it the newest chat of its work item.
 */
export function suspendRefusedSession(sessionId: string): void {
  db.update(agentSessions)
    .set({ status: 'suspended' })
    .where(eq(agentSessions.id, sessionId))
    .run();
}
