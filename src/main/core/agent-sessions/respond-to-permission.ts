import { permissionPublicationService } from '@main/core/commands/permission-publication-service';
import { getActiveSessions } from '@main/core/work-items/active-sessions';

export type RespondToPermissionOutcome =
  | { ok: true }
  | { ok: false; reason: 'no_session' }
  | { ok: false; reason: 'failed'; message: string };

/**
 * The single answer path for a pending permission request, whoever answered
 * (design §4): the owner's click (acp/controller.ts RPC) and a teammate's
 * delivered permission_response command (command-inbox-service) both land
 * here, so the local-resolution tap fires identically for both — the stream
 * item flips to resolved (owner UI card clears) and the publication service
 * enqueues the cloud retraction (participant buttons clear via broadcast).
 * resolvedBy is the answering cloud user id for the command path, null for
 * the owner app.
 */
export async function respondToWorkItemPermission(
  workItemId: string,
  requestId: string,
  optionId: string,
  resolvedBy: string | null
): Promise<RespondToPermissionOutcome> {
  const published = permissionPublicationService.getPublishedRequest(requestId);
  if (!published) return { ok: false, reason: 'failed', message: 'Unknown permission request' };
  // Only the session that asked hears the answer, and only for its own work item.
  const session = getActiveSessions(workItemId).find((s) => s.sessionId === published.sessionId);
  if (!session?.chatHandle) return { ok: false, reason: 'no_session' };

  try {
    if (!session.chatHandle.respondToPermission(requestId, optionId)) {
      return {
        ok: false,
        reason: 'failed',
        message: 'The agent is no longer waiting for this answer',
      };
    }
  } catch (e) {
    return { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) };
  }
  session.bridge.resolvePermissionItem(workItemId, requestId);
  permissionPublicationService.resolve(requestId, optionId, resolvedBy);
  return { ok: true };
}
