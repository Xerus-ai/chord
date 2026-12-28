import { resolvePermissionMode } from '@shared/agent-control-catalog';
import { getAgentControlCatalog } from '@main/core/agent-catalog/catalog-service';
import { getActiveSessions } from '@main/core/work-items/active-sessions';
import { withSavedDefaultMode } from './default-permission-mode';
import type { ChatPermissionMode } from './permission-mode-store';

/**
 * Switches the live chat sessions a mode pick targets — one session, or
 * every chat session of the work item (Codex reads the mode as each turn
 * starts). No pick means the agent's saved default; each resolves the
 * pick against its own catalog, so a mode one agent lacks puts it in its
 * catalog default. PTY sessions have no live switch.
 */
export async function applyLivePermissionMode(
  workItemId: string,
  mode: ChatPermissionMode,
  sessionId: string | undefined
): Promise<void> {
  const live = getActiveSessions(workItemId).filter(
    (s) => s.kind === 'chat' && (sessionId === undefined || s.sessionId === sessionId)
  );
  await Promise.all(
    live.map(async (s) => {
      try {
        if (!s.chatHandle || !s.providerId) return;
        const catalog = await getAgentControlCatalog(s.providerId, s.sessionId);
        const pick = await withSavedDefaultMode(mode, s.providerId);
        const resolved = resolvePermissionMode(catalog, s.launch?.model ?? null, pick);
        if (resolved) await s.chatHandle.setPermissionMode(resolved.id);
      } catch (e) {
        throw new Error(`Failed to switch the live session's permission mode: ${String(e)}`);
      }
    })
  );
}
