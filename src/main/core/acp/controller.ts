import type { AgentQuestionAnswers } from '@shared/agent-questions';
import { createRPCController } from '@shared/ipc/rpc';
import { err, ok } from '@shared/result';
import { respondToWorkItemPermission } from '@main/core/agent-sessions/respond-to-permission';
import { respondToWorkItemPlan } from '@main/core/agent-sessions/respond-to-plan';
import { respondToWorkItemQuestion } from '@main/core/agent-sessions/respond-to-question';
import { updateArtifactStatus } from '@main/core/artifacts/updateArtifactStatus';
import { getActiveSession, getActiveSessions } from '@main/core/work-items/active-sessions';
import { acpArgSchemas } from './controller-args';

const handlers = {
  // The owner-click half of the shared answer path (respond-to-permission.ts)
  // — the same fan a delivered permission_response command uses, so the
  // local-resolution tap (stream item + cloud retraction) fires either way.
  respondToPermission: async (args: {
    workItemId: string;
    requestId: string;
    optionId: string;
  }) => {
    const outcome = await respondToWorkItemPermission(
      args.workItemId,
      args.requestId,
      args.optionId,
      null
    );
    if (outcome.ok) return ok();
    if (outcome.reason === 'no_session') return err({ type: 'no_session' as const });
    return err({ type: 'failed' as const, message: outcome.message });
  },

  /** The question card's answer, or null when the user dismissed it. */
  respondToQuestion: (args: {
    workItemId: string;
    requestId: string;
    answers: AgentQuestionAnswers | null;
  }) => {
    if (respondToWorkItemQuestion(args.workItemId, args.requestId, args.answers)) return ok();
    return err({ type: 'no_session' as const });
  },

  /** Ends the running turn of one chat session; its siblings keep working. */
  cancelSession: async (sessionId: string) => {
    const handle = getActiveSession(sessionId)?.chatHandle;
    if (!handle) return err({ type: 'no_session' as const });

    try {
      await handle.interrupt();
      return ok();
    } catch (e) {
      return err({ type: 'failed' as const, message: String((e as Error)?.message || e) });
    }
  },

  respondToPlan: async (args: {
    workItemId: string;
    artifactId: string;
    planItemId: string;
    action: 'approve' | 'reject' | 'adjust';
    feedback?: string;
  }) => {
    const outcome = await respondToWorkItemPlan(
      args.workItemId,
      args.planItemId,
      args.action,
      args.feedback
    );
    if (!outcome.ok) {
      if (outcome.reason === 'no_session') return err({ type: 'no_session' as const });
      return err({ type: 'failed' as const, message: outcome.message });
    }

    const newStatus = args.action === 'approve' ? ('approved' as const) : ('draft' as const);
    if (args.artifactId) {
      await updateArtifactStatus(args.artifactId, newStatus);
    }

    return ok();
  },

  getSessionStatus: (workItemId: string) => {
    return ok({ active: getActiveSessions(workItemId).some((session) => session.chatHandle) });
  },
};

export const acpController = createRPCController(handlers, acpArgSchemas);
