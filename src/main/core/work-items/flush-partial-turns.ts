import { log } from '@main/lib/logger';
import { listActiveSessions } from './active-sessions';

/** Persist in-flight turns across every active chat session — called from
    before-quit, where sessions die with the process and would otherwise
    lose everything streamed since the turn began. */
export function flushAllPartialTurns(): void {
  for (const session of listActiveSessions()) {
    if (session.kind !== 'chat' || !session.bridge) continue;
    try {
      session.bridge.flushPartialTurn(session.workItemId);
    } catch (e) {
      log.warn('flush-partial-turns: failed to flush partial turn on quit', {
        sessionId: session.sessionId,
        error: String(e),
      });
    }
  }
}
