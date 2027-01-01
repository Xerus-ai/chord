import { BrowserWindow } from 'electron';
import { type AgentProviderId } from '@shared/agent-provider-registry';
import { agentEventChannel, type AgentEvent } from '@shared/events/agentEvents';
import { makePtyId } from '@shared/ptyId';
import { type Pty } from '@main/core/pty/pty';
import { resolveSessionWorktreeRow } from '@main/core/worktrees/worktree-lookup';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { createClassifier } from './classifiers';
import { stripAnsi, type ClassificationResult } from './classifiers/base';
import { maybeShowNotification } from './notification';
import { isPendingPrompt, recordHookPromptEvent } from './pending-hook-prompts';

const IDLE_THRESHOLD_MS = 2500;
const COOLDOWN_MS = 10_000;
const EDGE_RESET_THRESHOLD = 20;

// ── Helpers ──────────────────────────────────────────────────────────

function isSubstantiveOutput(chunk: string): boolean {
  return stripAnsi(chunk).trim().length > 0;
}

function classificationKey(result: ClassificationResult): string | undefined {
  if (!result) return undefined;
  return result.type === 'notification' ? `${result.type}:${result.notificationType}` : result.type;
}

function isAppFocused(): boolean {
  return BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isFocused());
}

// ── Emission guard ───────────────────────────────────────────────────

/**
 * Holds back repeats, and changes that follow too soon. Whether the agent waits
 * on the user is never held back: it prints nothing more while it waits, or
 * once it is idle again, so nothing later would correct a dropped change.
 */
function createEmissionGuard() {
  let isWaiting = false;
  let lastEmittedKey: string | undefined;
  let lastEmitTime = 0;
  let chunksSinceLastEmit = 0;

  return {
    onVisibleChunk() {
      chunksSinceLastEmit++;
      if (chunksSinceLastEmit > EDGE_RESET_THRESHOLD) {
        lastEmittedKey = undefined;
      }
    },

    shouldEmit(result: ClassificationResult): boolean {
      const key = classificationKey(result);
      const waits =
        result?.type === 'notification' && isPendingPrompt(result.type, result.notificationType);
      const waitingChanged = waits !== isWaiting;

      if (!key) lastEmittedKey = undefined;
      if (!waitingChanged && (!key || key === lastEmittedKey)) return false;

      const now = Date.now();
      if (!waitingChanged && now - lastEmitTime < COOLDOWN_MS) return false;

      isWaiting = waits;
      lastEmittedKey = key;
      // A prompt merely gone is no reason to hold back what the agent does next.
      if (key) lastEmitTime = now;
      chunksSinceLastEmit = 0;
      return true;
    },
  };
}

export function wireAgentClassifier({
  pty,
  providerId,
  projectId,
  taskId,
  conversationId,
}: {
  pty: Pty;
  providerId: AgentProviderId;
  projectId: string;
  taskId: string;
  conversationId: string;
}): void {
  const classifier = createClassifier(providerId);
  const ptyId = makePtyId(providerId, conversationId);
  const guard = createEmissionGuard();

  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  pty.onExit(() => {
    if (idleTimer) clearTimeout(idleTimer);
  });

  pty.onData((chunk) => {
    classifier.classify(chunk);

    if (!isSubstantiveOutput(chunk)) return;

    guard.onVisibleChunk();

    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      try {
        const result = classifier.classify('');
        if (!guard.shouldEmit(result)) return;

        // `conversationId` is the agent session id (see AgentSessionExited's
        // comment) — resolve its worktree the same way the hook path does.
        // Fail fast: a classifier still wired to a torn-down session is a bug.
        const worktree = resolveSessionWorktreeRow(conversationId);

        // No result: output pushed the agent's prompt away without saying what
        // it does now. A notification without a type reports just that.
        const event: AgentEvent = {
          type: result?.type ?? 'notification',
          source: 'classifier',
          ptyId,
          providerId,
          conversationId,
          taskId,
          projectId,
          workItemId: worktree.workItemId,
          sessionId: conversationId,
          worktreeId: worktree.id,
          timestamp: Date.now(),
          payload: {
            message: result?.message,
            notificationType: result?.type === 'notification' ? result.notificationType : undefined,
          },
        };
        recordHookPromptEvent(event);
        const appFocused = isAppFocused();
        void maybeShowNotification(event, appFocused);
        events.emit(agentEventChannel, { event, appFocused }, worktree.workItemId);
      } catch (err) {
        log.warn('wireAgentClassifier: idle check failed', { error: String(err) });
      }
    }, IDLE_THRESHOLD_MS);
  });
}
