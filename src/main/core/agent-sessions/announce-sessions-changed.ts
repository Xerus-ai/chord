import { agentSessionsChangedChannel } from '@shared/events/agentEvents';
import { events } from '@main/lib/events';

/** Tells the renderer `workItemId`'s sessions changed (`agentSessionsChangedChannel`). */
export function announceSessionsChanged(workItemId: string): void {
  events.emit(agentSessionsChangedChannel, { workItemId });
}

/**
 * Starts a terminal whose row was just written. A start that works announces
 * the row itself (`registerActiveSession`), so only a failed one is announced
 * here. Never announce the row before its start: the renderer would mount the
 * terminal's tab, and that resumes the session, starting it a second time.
 */
export async function startAnnouncedTerminal(
  workItemId: string,
  start: () => Promise<unknown>
): Promise<void> {
  try {
    await start();
  } catch (error) {
    announceSessionsChanged(workItemId);
    throw error;
  }
}
