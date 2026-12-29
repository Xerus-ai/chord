import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { agentSessions } from '@main/db/schema-work-items';
import { log } from '@main/lib/logger';
import { getActiveSession } from './active-sessions';
import { waitForSessionExit } from './session-exit-waiters';
import { getSessionLaunch, LAUNCH_WAIT_MS } from './session-launches';
import { stopSession } from './session-service';

// How long a stopped session's process gets to exit before the checkout is
// removed anyway (the removal then reports what still holds it).
const EXIT_WAIT_MS = 5_000;

/**
 * Stops a session and waits for its process to be gone. `stopSession` only
 * asks it to go; the exit lands later, and a checkpoint e2e run removed its
 * worktree 67 ms before the agent's process exited — "Permission denied",
 * folder left behind.
 *
 * An agent still launching is waited for as well: the stop makes `startSession`
 * end it as soon as it is up, and a launch that fails leaves nothing to wait
 * for. A session that is neither is still stopped, which cancels the restart a
 * crashed chat may have pending.
 */
async function stopAndAwaitExit(sessionId: string): Promise<void> {
  const launch = getSessionLaunch(sessionId);
  if (!launch && !getActiveSession(sessionId)) return stopSession(sessionId);

  // Counted from here, and `stopSession` first gives a launch its own time.
  const exitWaitMs = launch ? LAUNCH_WAIT_MS + EXIT_WAIT_MS : EXIT_WAIT_MS;
  const exited = waitForSessionExit(sessionId, exitWaitMs);
  await stopSession(sessionId);
  const gone = launch
    ? Promise.race([exited, launch.then((launched) => (launched ? exited : true))])
    : exited;
  if (!(await gone)) {
    log.warn('[work-items] session still running after stop; removing its checkout anyway', {
      sessionId,
    });
  }
}

/**
 * Stops what still runs inside a checkout about to be removed. A session's
 * process — a terminal tab's shell, an agent — keeps its cwd in the checkout,
 * and on Windows `git worktree remove` then fails ("Permission denied") and
 * the folder stays on disk for good. Deleting a work item with a terminal open
 * left its worktree behind exactly so.
 *
 * Callers close the lanes first (`whileRemovingLanes`), so no session starts
 * in one after it was stopped here.
 */
export async function stopWorkItemSessions(workItemId: string): Promise<void> {
  const rows = db
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(eq(agentSessions.workItemId, workItemId))
    .all();
  await Promise.all(rows.map(({ id }) => stopAndAwaitExit(id)));
}

/** The same for one lane being archived: the sessions bound to that worktree. */
export async function stopWorktreeSessions(worktreeId: string): Promise<void> {
  const rows = db
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(eq(agentSessions.worktreeId, worktreeId))
    .all();
  await Promise.all(rows.map(({ id }) => stopAndAwaitExit(id)));
}
