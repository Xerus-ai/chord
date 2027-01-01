/**
 * Claude ends every turn with one result, a failed or interrupted turn included. The bug this
 * catches (devstation-tv8n.215): a failed result brought no usage of its own, so the turn was saved
 * with the usage of the turn before it. That it ends the turn is checked along the way.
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
const { chatMessages, repos, workItems } = await import('@main/db/schema-work-items');
const { AgentEventBridge } = await import('@main/core/chat-messages/agent-event-bridge');
const { bridgeSDKEvent } = await import('./bridge-sdk-events');
const { createSDKMessageTranslator } = await import('./sdk-message-translator');

it('saves a failed turn with its own usage, and ends it', async () => {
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

  receive({
    type: 'result',
    subtype: 'error_during_execution',
    errors: [],
    usage: {
      input_tokens: 10,
      cache_creation_input_tokens: 200,
      cache_read_input_tokens: 3000,
      output_tokens: 20,
    },
    total_cost_usd: 0.01,
  });
  expect(bridge.hasTurnInFlight()).toBe(false);

  // Its own usage: without it the turn was saved with the previous turn's.
  const [saved] = await db.select().from(chatMessages);
  expect(JSON.parse(saved.metadata!).usage).toEqual({
    inputTokens: 3210,
    outputTokens: 20,
    totalCostUsd: 0.01,
  });
});
