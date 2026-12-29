import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PermissionResult, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentOutputEvent } from '@shared/events/agentOutputEvents';
import {
  readCodexTestAnswers,
  writeCodexTestServer,
} from '@main/core/codex-app-server/_testing/codex-test-server';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import type { ChatSessionHandle } from './chat-handle';

/**
 * The shared answer path for the transports whose requests are not ACP's:
 * Codex (real processes speaking its protocol) and Claude (the gate its
 * `canUseTool` calls park in). The ledger of published requests is real.
 */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { db } = await import('@main/db/client');
const { repos, workItems } = await import('@main/db/schema-work-items');
const { AgentEventBridge } = await import('@main/core/chat-messages/agent-event-bridge');
const { createClaudePermissionGate } = await import('@main/core/claude-sdk/claude-permission-gate');
const { startCodexSession } = await import('@main/core/codex-app-server/codex-session');
const { executePermissionResponse } = await import('@main/core/commands/command-executors');
const { registerActiveSession, unregisterActiveSession } = await import(
  '@main/core/work-items/active-sessions'
);
const { respondToWorkItemPermission } = await import('./respond-to-permission');

const OWNER = 'user-ada';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-answer-')));
const cleanups: (() => void | Promise<void>)[] = [];

beforeAll(async () => {
  await db.insert(repos).values({ id: 'r-1', alias: 'repo', path: root });
  await db
    .insert(workItems)
    .values({ id: 'item-1', repoId: 'r-1', repoPath: root, name: 'Answers' });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

afterAll(() => {
  removeDirSync(root);
});

/** Shows the session's permission requests as the app does; `ids` lists them. */
function publishRequests(sessionId: string) {
  const bridge = new AgentEventBridge('Agent');
  bridge.setSessionId(sessionId);
  const ids: string[] = [];
  const onEvent = (event: AgentOutputEvent) => {
    if (event.type !== 'permission_request') return;
    ids.push(event.requestId);
    bridge.handlePermission('item-1', event);
  };
  return { bridge, ids, onEvent };
}

describe('respondToWorkItemPermission', () => {
  it('answers each Codex chat its own request, though both number it 0', async () => {
    const chats = [];
    for (const sessionId of ['codex-1', 'codex-2']) {
      const server = writeCodexTestServer(root, sessionId);
      const { bridge, ids, onEvent } = publishRequests(sessionId);
      let markExited = () => {};
      const exited = new Promise<void>((resolve) => {
        markExited = resolve;
      });
      const chatHandle = await startCodexSession({
        command: server.command,
        cwd: root,
        env: { CODEX_HOME: join(root, `${sessionId}-home`) },
        selection: { model: null, effort: null, fast: false },
        permissionMode: () => null,
        onEvent,
        onThreadId: () => {},
        onStderr: () => {},
        onExit: () => markExited(),
      });
      registerActiveSession({
        sessionId,
        workItemId: 'item-1',
        providerId: 'codex',
        mode: 'codex-app-server',
        kind: 'chat',
        bridge,
        chatHandle,
      });
      cleanups.push(() => {
        unregisterActiveSession(sessionId);
        void chatHandle.close();
        // The server runs in `root`; Windows cannot remove the folder before it exits.
        return exited;
      });
      chatHandle.sendMessage('go');
      await vi.waitFor(() => expect(ids).toHaveLength(1));
      chats.push({ server, requestId: ids[0] });
    }

    const [first, second] = chats;
    expect(await respondToWorkItemPermission('item-1', second.requestId, 'decline', null)).toEqual({
      ok: true,
    });
    await vi.waitFor(() =>
      expect(readCodexTestAnswers(second.server)).toEqual([{ decision: 'decline' }])
    );
    expect(readCodexTestAnswers(first.server)).toEqual([]);

    expect(await respondToWorkItemPermission('item-1', first.requestId, 'accept', null)).toEqual({
      ok: true,
    });
    await vi.waitFor(() =>
      expect(readCodexTestAnswers(first.server)).toEqual([{ decision: 'accept' }])
    );
  });

  it.each([
    { issuer: 'user-grace', stored: false },
    { issuer: OWNER, stored: true },
  ])('stores Claude permission rules only for the owner ($issuer)', async ({ issuer, stored }) => {
    const sessionId = `claude-${issuer}`;
    const { bridge, onEvent } = publishRequests(sessionId);
    const gate = createClaudePermissionGate(onEvent);
    const rules: PermissionUpdate[] = [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }],
        behavior: 'allow',
        destination: 'localSettings',
      },
    ];
    registerActiveSession({
      sessionId,
      workItemId: 'item-1',
      providerId: 'claude',
      mode: 'claude-sdk',
      kind: 'chat',
      bridge,
      chatHandle: { respondToPermission: gate.respondToPermission } as ChatSessionHandle,
    });
    cleanups.push(() => void unregisterActiveSession(sessionId));
    const requestId = `request-${issuer}`;
    const result: Promise<PermissionResult> = gate.requestToolPermission(
      'Bash',
      { command: 'rm -rf build' },
      {
        signal: new AbortController().signal,
        suggestions: rules,
        toolUseID: 'tool-1',
        requestId,
      }
    );

    await executePermissionResponse({
      id: `command-${issuer}`,
      work_item_id: 'item-1',
      session_id: null,
      issuer_id: issuer,
      kind: 'permission_response',
      payload: { request_id: requestId, option_id: 'allow_always' },
      status: 'claimed',
      status_reason: null,
      claimed_by_device: 'device-ada',
      claimed_at: '2026-12-28T10:00:01Z',
      acked_at: null,
      expires_at: null,
      created_at: '2026-12-28T10:00:00Z',
      work_item_creator_id: OWNER,
      work_item_approval_policy: 'participants',
    });

    const answer = await result;
    expect(answer.behavior).toBe('allow');
    expect('updatedPermissions' in answer ? answer.updatedPermissions : undefined).toEqual(
      stored ? rules : undefined
    );
  });
});
