import type {
  EffortLevel,
  McpSdkServerConfigWithInstance,
  PermissionMode,
  Query,
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentOutputEvent } from '@shared/events/agentOutputEvents';
import { CHORD_MCP_SERVER_NAME } from '@main/core/agent-artifact-tools/chord-server-name';
import type { ChatSessionHandle } from '@main/core/agent-sessions/chat-handle';
import { TransportError } from '@main/core/agent-sessions/errors';
import { log } from '@main/lib/logger';
import { resolvePackagedClaudeExecutable } from './claude-executable-path';
import { buildClaudeFlagSettings } from './claude-flag-settings';
import { createClaudePermissionGate } from './claude-permission-gate';
import type { ClaudeProjectGate } from './claude-project-gate';
import { consumeStream } from './consume-sdk-stream';
import { buildPathTranslationHooks } from './path-translation-hooks';
import { buildPublishNudgeHooks } from './publish-nudge-hooks';
import { createMessageInput, toUserMessage } from './sdk-message-input';

export interface ClaudeSDKSessionOptions {
  initialPrompt?: string;
  cwd: string;
  workItemId: string;
  model?: string;
  effort?: EffortLevel;
  fast: boolean;
  permissionMode?: PermissionMode;
  /** Chord's artifact tools; null while "Let agents create artifacts" is off. */
  chordMcpServer: McpSdkServerConfigWithInstance | null;
  /** How the repository's Claude config loads (`claude-project-gate.ts`). */
  projectGate: ClaudeProjectGate;
  sessionId?: string;
  isResuming?: boolean;
  /** The lane environment, layered over Chord's own. */
  env?: Record<string, string>;
  abortController: AbortController;
  onEvent: (event: AgentOutputEvent) => void;
  onSessionId: (externalSessionId: string) => void;
  /** The mode the CLI reports running in — at start, and whenever it changes (e.g. leaving plan). */
  onPermissionMode: (mode: PermissionMode) => void;
  onExit: (code: number) => void;
}

/** The Claude transport's handle: the shared chat controls plus its plan-approval tool gate. */
export interface ClaudeSDKSessionHandle extends ChatSessionHandle {
  /** Blocks all subsequent canUseTool calls until releaseToolsForPlan is called. */
  holdToolsForPlan: () => void;
  /** Releases the plan gate so blocked canUseTool calls proceed. */
  releaseToolsForPlan: () => void;
}

export async function startClaudeSDKSession(
  opts: ClaudeSDKSessionOptions
): Promise<ClaudeSDKSessionHandle> {
  const input = createMessageInput();
  let q: Query;
  const permissions = createClaudePermissionGate(opts.onEvent);

  try {
    // Loaded on first use so the Claude Agent SDK stays out of the startup module graph.
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    q = query({
      prompt: input.iterable,
      options: {
        model: opts.model,
        effort: opts.effort,
        // Claude Code's own instructions, as in a terminal: the SDK sends none unless asked.
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        // Chord's settings outrank the repository's: the gate's overrides
        // keep what the user did not approve from running.
        settings: {
          ...buildClaudeFlagSettings({
            fast: opts.fast,
            chordArtifactsEnabled: opts.chordMcpServer !== null,
          }),
          ...opts.projectGate.settings,
        },
        settingSources: opts.projectGate.settingSources,
        // The one query() a session runs, fresh or resumed: the chord server
        // rides on both, so a resumed conversation keeps its publish tool.
        mcpServers: opts.chordMcpServer
          ? { [CHORD_MCP_SERVER_NAME]: opts.chordMcpServer }
          : undefined,
        cwd: opts.cwd,
        env: opts.env ? { ...process.env, ...opts.env } : undefined,
        pathToClaudeCodeExecutable: resolvePackagedClaudeExecutable(),
        permissionMode: opts.permissionMode ?? 'default',
        // Lets the mode menu switch to Full access; the session starts in the mode above.
        allowDangerouslySkipPermissions: true,
        canUseTool: (toolName, toolInput, context) =>
          permissions.requestToolPermission(toolName, toolInput, context),
        abortController: opts.abortController,
        resume: opts.isResuming && opts.sessionId ? opts.sessionId : undefined,
        hooks: {
          ...buildPathTranslationHooks(opts.cwd),
          // Only with the publish tool: a nudge toward a tool the agent lacks is noise.
          ...(opts.chordMcpServer
            ? buildPublishNudgeHooks({ workItemId: opts.workItemId, cwd: opts.cwd })
            : {}),
        },
        persistSession: true,
        includePartialMessages: true,
        forwardSubagentText: true,
      },
    });
  } catch (e) {
    throw new TransportError(`Failed to create Claude SDK session: ${String(e)}`, 'claude');
  }

  if (opts.initialPrompt) {
    input.push(toUserMessage(opts.initialPrompt));
  }

  consumeStream(q, opts).catch((e) => {
    if (opts.abortController.signal.aborted) return;
    log.error('claude-sdk-session: stream error', { error: String(e) });
    opts.onEvent({ type: 'error', message: String(e) });
    opts.onExit(1);
  });

  return {
    sendMessage: (text: string) => {
      input.push(toUserMessage(text));
    },
    applySelection: async (resolve) => {
      const selection = await resolve();
      await q.setModel(selection.model ?? undefined);
      await q.applyFlagSettings({
        // Narrowed against the probed catalog, whose levels are the SDK's own.
        effortLevel: selection.effort as EffortLevel | null,
        fastMode: selection.fast,
      });
      return selection;
    },
    setPermissionMode: async (mode) => {
      // Resolved against the probed catalog, whose ids are the SDK's own.
      await q.setPermissionMode(mode as PermissionMode);
    },
    interrupt: async () => {
      try {
        await q.interrupt();
      } catch (e) {
        log.debug('claude-sdk-session: interrupt error', { error: String(e) });
      }
    },
    holdToolsForPlan: permissions.holdToolsForPlan,
    releaseToolsForPlan: permissions.releaseToolsForPlan,
    respondToPlan: permissions.respondToPlan,
    respondToQuestion: permissions.respondToQuestion,
    respondToPermission: permissions.respondToPermission,
    close: () => {
      permissions.close();
      input.end();
      q.close();
    },
  };
}
