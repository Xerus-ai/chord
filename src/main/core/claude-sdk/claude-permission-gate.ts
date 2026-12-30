import type { PermissionResult, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import type { AcpPermissionOption } from '@shared/acp-types';
import type { AgentOutputEvent } from '@shared/events/agentOutputEvents';
import type { ChatSessionHandle } from '@main/core/agent-sessions/chat-handle';
import {
  ASK_USER_QUESTION_TOOL,
  toClaudeAnsweredInput,
  toClaudeQuestions,
} from './claude-questions';
import { parsePlanText } from './sdk-message-translator';

interface PendingPermission {
  resolve: (result: PermissionResult) => void;
  input: Record<string, unknown>;
  suggestions?: PermissionUpdate[];
  toolUseID: string;
  /** An AskUserQuestion call: settled by respondToQuestion, never by a permission answer. */
  isQuestion?: boolean;
}

/**
 * One Claude session's gated tool calls: each `canUseTool` call parks here
 * until its permission, question or plan card is answered.
 */
export function createClaudePermissionGate(onEvent: (event: AgentOutputEvent) => void) {
  const pendingPermissions = new Map<string, PendingPermission>();
  let planGatePromise: Promise<void> | null = null;
  let planGateResolve: (() => void) | null = null;

  function releasePlanGate(): void {
    if (!planGateResolve) return;
    planGateResolve();
    planGateResolve = null;
    planGatePromise = null;
  }

  function resolvePermission(requestId: string, result: PermissionResult): void {
    const pending = pendingPermissions.get(requestId);
    if (!pending) return;
    pendingPermissions.delete(requestId);
    pending.resolve(result);
  }

  // Without this callback the SDK auto-denies every gated tool call and the
  // model answers in prose ("please approve...") with nothing rendered in the
  // UI. The prompt is parked until the user answers the emitted
  // permission_request via respondToPermission — the SDK sets no deadline.
  async function requestToolPermission(
    toolName: string,
    toolInput: Record<string, unknown>,
    context: {
      signal: AbortSignal;
      suggestions?: PermissionUpdate[];
      title?: string;
      toolUseID: string;
      requestId: string;
    }
  ): Promise<PermissionResult> {
    if (planGatePromise) {
      await planGatePromise;
    }

    // EnterPlanMode is not a user-facing gate: it only switches the CLI into
    // plan mode. Suggestions are passed through so the CLI applies its
    // proposed mode transition.
    if (/^enter_?plan_?mode$/i.test(toolName)) {
      return {
        behavior: 'allow',
        updatedInput: toolInput,
        updatedPermissions: context.suggestions,
        toolUseID: context.toolUseID,
      };
    }

    // ExitPlanMode IS the plan-approval gate. The call parks here — blocking
    // the agent's turn inside the tool — while the plan card rendered from
    // the tool INPUT (`plan` is the raw markdown) awaits the user's decision.
    // Approve resolves allow (the CLI leaves plan mode and continues the same
    // turn); adjust/reject resolve deny with the feedback as the message (the
    // CLI stays in plan mode and revises). This is what makes approval a
    // protocol reply instead of an injected "Plan approved" prompt that used
    // to trigger a spurious extra turn after implementation.
    if (/^exit_?plan_?mode$/i.test(toolName)) {
      const planText = typeof toolInput.plan === 'string' ? toolInput.plan : '';
      return new Promise<PermissionResult>((resolve) => {
        pendingPermissions.set(context.requestId, {
          resolve,
          input: toolInput,
          suggestions: context.suggestions,
          toolUseID: context.toolUseID,
        });

        context.signal.addEventListener(
          'abort',
          () => {
            resolvePermission(context.requestId, {
              behavior: 'deny',
              message: 'The plan request was aborted before the user responded.',
              toolUseID: context.toolUseID,
            });
          },
          { once: true }
        );

        onEvent({
          type: 'plan_request',
          requestId: context.requestId,
          plan: planText,
          planFilePath:
            typeof toolInput.planFilePath === 'string' ? toolInput.planFilePath : undefined,
          entries: parsePlanText(planText),
          parked: true,
        });
      });
    }

    // AskUserQuestion parks the same way, but its card is the question card,
    // answered through respondToQuestion.
    const isQuestion = toolName === ASK_USER_QUESTION_TOOL;
    return new Promise<PermissionResult>((resolve) => {
      pendingPermissions.set(context.requestId, {
        resolve,
        input: toolInput,
        suggestions: context.suggestions,
        toolUseID: context.toolUseID,
        isQuestion,
      });

      context.signal.addEventListener(
        'abort',
        () => {
          if (isQuestion && pendingPermissions.has(context.requestId)) {
            onEvent({ type: 'question_withdrawn', requestId: context.requestId });
          }
          resolvePermission(context.requestId, {
            behavior: 'deny',
            message: 'Tool use aborted before the user responded.',
            toolUseID: context.toolUseID,
          });
        },
        { once: true }
      );

      if (isQuestion) {
        onEvent({
          type: 'question_request',
          requestId: context.requestId,
          questions: toClaudeQuestions(toolInput),
        });
        return;
      }

      const options: AcpPermissionOption[] = [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
      ];
      if (context.suggestions?.length) {
        options.push({ optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' });
      }
      options.push({ optionId: 'reject_once', name: 'Deny', kind: 'reject_once' });

      onEvent({
        type: 'permission_request',
        requestId: context.requestId,
        name: toolName,
        kind: 'tool',
        title: context.title,
        input: toolInput,
        options,
      });
    });
  }

  const answers: Pick<
    ChatSessionHandle,
    'respondToPlan' | 'respondToQuestion' | 'respondToPermission'
  > = {
    respondToPlan: (
      requestId: string,
      action: 'approve' | 'reject' | 'adjust',
      feedback?: string
    ): boolean => {
      const pending = pendingPermissions.get(requestId);
      if (!pending || pending.isQuestion) return false;

      if (action === 'approve') {
        resolvePermission(requestId, {
          behavior: 'allow',
          updatedInput: pending.input,
          // The CLI's proposed mode transition out of plan mode rides on the
          // suggestions — without them approval leaves the session planning.
          updatedPermissions: pending.suggestions,
          toolUseID: pending.toolUseID,
        });
      } else {
        const message =
          action === 'adjust' && feedback
            ? `The user wants the plan adjusted before approval: ${feedback}`
            : 'The user rejected this plan. Stay in plan mode and propose a different approach.';
        resolvePermission(requestId, {
          behavior: 'deny',
          message,
          toolUseID: pending.toolUseID,
        });
      }
      return true;
    },
    respondToQuestion: (requestId, answers) => {
      const pending = pendingPermissions.get(requestId);
      if (!pending?.isQuestion) return false;
      resolvePermission(
        requestId,
        answers === null
          ? {
              behavior: 'deny',
              message: 'The user dismissed the question without answering.',
              toolUseID: pending.toolUseID,
            }
          : {
              behavior: 'allow',
              updatedInput: toClaudeAnsweredInput(pending.input, answers),
              toolUseID: pending.toolUseID,
            }
      );
      return true;
    },
    respondToPermission: (requestId: string, optionId: string): boolean => {
      const pending = pendingPermissions.get(requestId);
      if (!pending || pending.isQuestion) return false;

      if (optionId === 'allow_always') {
        resolvePermission(requestId, {
          behavior: 'allow',
          updatedInput: pending.input,
          updatedPermissions: pending.suggestions,
          toolUseID: pending.toolUseID,
        });
      } else if (optionId === 'allow_once') {
        resolvePermission(requestId, {
          behavior: 'allow',
          updatedInput: pending.input,
          toolUseID: pending.toolUseID,
        });
      } else {
        resolvePermission(requestId, {
          behavior: 'deny',
          message: 'The user denied this tool use.',
          toolUseID: pending.toolUseID,
        });
      }
      return true;
    },
  };

  return {
    requestToolPermission,
    ...answers,
    holdToolsForPlan: () => {
      if (!planGatePromise) {
        planGatePromise = new Promise<void>((resolve) => {
          planGateResolve = resolve;
        });
      }
    },
    releaseToolsForPlan: releasePlanGate,
    /** Denies whatever still waits: the session is over. */
    close: () => {
      releasePlanGate();
      for (const requestId of [...pendingPermissions.keys()]) {
        const pending = pendingPermissions.get(requestId)!;
        resolvePermission(requestId, {
          behavior: 'deny',
          message: 'Session closed before the user responded.',
          toolUseID: pending.toolUseID,
        });
      }
    },
  };
}
