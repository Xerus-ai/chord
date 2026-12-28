import { eq } from 'drizzle-orm';
import { getAgentControlCatalog } from '@main/core/agent-catalog/catalog-service';
import { getActiveSession, setActiveSessionLaunch } from '@main/core/work-items/active-sessions';
import { db } from '@main/db/client';
import { workItems } from '@main/db/schema-work-items';
import { applyLivePermissionMode } from './apply-live-permission-mode';
import { getChatPermissionMode } from './permission-mode-store';
import { launchConfigChanged, resolveChatLaunchConfig } from './session-config-store';

/**
 * Applies a session tab's new model/effort/fast pick to its running agent, so
 * the next turn uses it without restarting the conversation. PTY transports take their selection only at launch; for them
 * the stored pick makes `deliverToLiveSession` restart the session on its
 * next send.
 */
export async function applyLiveChatSelection(sessionId: string): Promise<void> {
  const active = getActiveSession(sessionId);
  if (!active?.chatHandle || !active.providerId || active.kind !== 'chat') return;
  const [item] = db
    .select()
    .from(workItems)
    .where(eq(workItems.id, active.workItemId))
    .limit(1)
    .all();

  const { providerId, chatHandle } = active;
  const resolveSelection = async () =>
    resolveChatLaunchConfig(await getAgentControlCatalog(providerId, sessionId), item, sessionId);
  const next = await resolveSelection();
  await chatHandle.applySelection(next);
  // An ACP agent reports a model's effort levels only once it runs that model,
  // so an effort picked with the model can only be resolved now.
  const settled = await resolveSelection();
  if (launchConfigChanged(next, settled)) await chatHandle.applySelection(settled);
  setActiveSessionLaunch(sessionId, settled);
  // The mode is resolved per model (Claude's auto mode is not on every
  // model), so a model switch re-applies the session's mode pick.
  await applyLivePermissionMode(
    active.workItemId,
    getChatPermissionMode(active.workItemId, sessionId),
    sessionId
  );
}
