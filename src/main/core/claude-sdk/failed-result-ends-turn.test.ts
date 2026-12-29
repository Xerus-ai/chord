/**
 * Claude ends every turn with one result, a failed or interrupted turn included. The bug this
 * catches (devstation-tv8n.215): a failed result left the turn open, so the chat was shown as
 * working until a later turn succeeded or its process ended.
 */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { expect, it, vi } from 'vitest';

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
const { bridgeSDKEvent } = await import('./bridge-sdk-events');
const { createSDKMessageTranslator } = await import('./sdk-message-translator');

it('a failed result ends the turn', async () => {
  await db.insert(repos).values({ id: 'r-failed', alias: 'chord', path: '/tmp/chord' });
  await db
    .insert(workItems)
    .values({ id: 'wi-failed', repoId: 'r-failed', repoPath: '/tmp/chord', name: 'Failed' });
  const bridge = new AgentEventBridge('Claude');
  const translate = createSDKMessageTranslator();
  const receive = (message: unknown) => {
    for (const event of translate(message as SDKMessage))
      bridgeSDKEvent(bridge, 'wi-failed', event);
  };

  receive({
    type: 'stream_event',
    parent_tool_use_id: null,
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Looking' } },
  });
  expect(bridge.hasTurnInFlight()).toBe(true);

  receive({ type: 'result', subtype: 'error_during_execution', errors: [] });
  expect(bridge.hasTurnInFlight()).toBe(false);
});
