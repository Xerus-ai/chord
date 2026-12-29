import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSessionHandle } from '@main/core/agent-sessions/chat-handle';
import type { ActiveSession } from '@main/core/work-items/active-sessions';

vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { db } = await import('@main/db/client');
const { agentSessions, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { AgentEventBridge } = await import('@main/core/chat-messages/agent-event-bridge');
const { collectLiveSessionStatus } = await import('./live-session-status');

const CHAT = { sessionId: 's-chat', workItemId: 'wi-live', worktreeId: 'wt-primary' };

beforeEach(async () => {
  await db.delete(agentSessions);
  await db.delete(workItemWorktrees);
  await db.delete(workItems);
  await db.delete(repos);
  await db.insert(repos).values({ id: 'r-live', alias: 'chord', path: '/tmp/chord' });
  await db
    .insert(workItems)
    .values({ id: 'wi-live', repoId: 'r-live', repoPath: '/tmp/chord', name: 'Live' });
  await db
    .insert(workItemWorktrees)
    .values({ id: 'wt-primary', workItemId: 'wi-live', path: '/tmp/chord', isPrimary: 1 });
  for (const [id, kind] of [
    ['s-chat', 'chat'],
    ['s-term', 'terminal'],
  ] as const) {
    await db.insert(agentSessions).values({ id, workItemId: 'wi-live', kind, status: 'active' });
  }
});

function structuredChat() {
  const bridge = new AgentEventBridge('Claude');
  bridge.setSessionId(CHAT.sessionId);
  const session: ActiveSession = {
    sessionId: CHAT.sessionId,
    workItemId: CHAT.workItemId,
    providerId: 'claude',
    kind: 'chat',
    mode: 'claude-sdk',
    bridge,
    chatHandle: {} as ChatSessionHandle,
  };
  return { bridge, session };
}

describe('collectLiveSessionStatus', () => {
  it('a structured chat runs from its turn start to its turn end, not while it sits idle', () => {
    const { bridge, session } = structuredChat();
    expect(collectLiveSessionStatus([session]).running).toEqual([]);

    bridge.handleAcpUpdate(CHAT.workItemId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Working.' },
    });
    expect(collectLiveSessionStatus([session]).running).toEqual([CHAT]);

    bridge.completeTurn(CHAT.workItemId);
    expect(collectLiveSessionStatus([session]).running).toEqual([]);
  });

  it('a PTY chat runs while its process lives; a terminal is only reported alive', () => {
    const pty: ActiveSession = {
      sessionId: CHAT.sessionId,
      workItemId: CHAT.workItemId,
      providerId: 'claude',
      kind: 'chat',
      mode: 'pty',
    };
    const terminal: ActiveSession = { ...pty, sessionId: 's-term', kind: 'terminal' };
    expect(collectLiveSessionStatus([pty, terminal])).toEqual({
      running: [CHAT],
      pendingInput: [],
      liveTerminalIds: ['s-term'],
    });
  });
});
