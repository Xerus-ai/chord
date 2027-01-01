import { expect, it, vi } from 'vitest';

vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { AgentEventBridge } = await import('./agent-event-bridge');

/**
 * Claude reports a background task's progress after the turn that started it. The update has no
 * card left to change, and no turn end follows it: a turn it opened would show the chat as working
 * until its process ends (devstation-tv8n.215).
 */
it('a tool update after the turn ended opens no turn', () => {
  const bridge = new AgentEventBridge('Claude');
  bridge.setSessionId('session-late-update');
  bridge.handleAcpUpdate('wi-late-update', {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'background-task',
    status: 'completed',
  });
  expect(bridge.hasTurnInFlight()).toBe(false);

  bridge.handleAcpUpdate('wi-late-update', {
    sessionUpdate: 'tool_call',
    toolCallId: 'new-task',
    title: 'Agent',
    status: 'in_progress',
  });
  expect(bridge.hasTurnInFlight()).toBe(true);
});
