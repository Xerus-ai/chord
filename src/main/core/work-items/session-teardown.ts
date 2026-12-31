import { withTimeout } from '@shared/result';
import { stopBridge } from '@main/core/chat-messages/pty-chat-bridge';
import { ptySessionRegistry } from '@main/core/pty/pty-session-registry';
import { log } from '@main/lib/logger';
import { capture } from '@main/lib/telemetry';
import type { ActiveSession } from './active-sessions';

/**
 * How long an agent may take to accept the interrupt before it is closed
 * anyway: one that stopped reading its input never accepts it.
 */
const INTERRUPT_TIMEOUT_MS = 2_000;

function ptyId(sessionId: string): string {
  return `session:${sessionId}`;
}

export async function teardownSession(
  session: ActiveSession,
  opts: { isOrphaned: boolean }
): Promise<void> {
  if (session.chatHandle) {
    try {
      await withTimeout(session.chatHandle.interrupt({ closing: true }), INTERRUPT_TIMEOUT_MS);
    } catch (error) {
      log.warn('session-teardown: closing an agent that did not take the interrupt', {
        sessionId: session.sessionId,
        error: String(error),
      });
    }
    // Awaited: lane Delete removes the checkout once this resolves.
    await session.chatHandle.close();
    session.abortController?.abort();
  } else {
    if (session.kind === 'chat') {
      stopBridge(session.sessionId);
    }
    const pid = ptyId(session.sessionId);
    const pty = ptySessionRegistry.get(pid);
    if (pty) {
      try {
        pty.kill();
      } catch {}
    }
    ptySessionRegistry.unregister(pid);
  }

  if (!opts.isOrphaned) {
    capture('agent_run_finished', { provider: session.providerId, exit_code: -1 });
  }
}
