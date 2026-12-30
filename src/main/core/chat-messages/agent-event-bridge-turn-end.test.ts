import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanMode } from './track-plan-approval';

/** What a turn leaves behind when it ends without finishing its work. */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { db } = await import('@main/db/client');
const { agentSessions, chatMessages, repos, workItems } = await import(
  '@main/db/schema-work-items'
);
const { AgentEventBridge } = await import('./agent-event-bridge');

const WORK_ITEM_ID = 'wi-turn-end';
const SESSION_ID = 'session-turn-end';

beforeEach(async () => {
  await db.delete(chatMessages);
  await db.delete(agentSessions);
  await db.delete(workItems);
  await db.delete(repos);
  await db.insert(repos).values({ id: 'r-1', alias: 'chord', path: '/tmp/chord' });
  await db
    .insert(workItems)
    .values({ id: WORK_ITEM_ID, repoId: 'r-1', repoPath: '/tmp/chord', name: 'Turn ends' });
  await db.insert(agentSessions).values({
    id: SESSION_ID,
    workItemId: WORK_ITEM_ID,
    kind: 'chat',
    agentProviderId: 'claude',
    status: 'active',
  });
});

function newBridge() {
  const bridge = new AgentEventBridge('Claude');
  bridge.setSessionId(SESSION_ID);
  return bridge;
}

function say(bridge: InstanceType<typeof AgentEventBridge>, text: string): string {
  bridge.handleAcpUpdate(WORK_ITEM_ID, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
  });
  const turnId = bridge.getLiveTurnSnapshot()?.turnId;
  if (!turnId) throw new Error('turn did not start');
  return turnId;
}

function metadata(turnId: string) {
  const [row] = db.select().from(chatMessages).where(eq(chatMessages.turnId, turnId)).all();
  return JSON.parse(row.metadata ?? '{}') as {
    usage?: unknown;
    items: { kind: string; status?: string }[];
  };
}

describe('a turn that ends early', () => {
  it('does not take the previous turn’s token count', () => {
    const bridge = newBridge();
    const first = say(bridge, 'One.');
    bridge.recordUsage({ inputTokens: 5000, outputTokens: 4, totalCostUsd: 0.5 });
    bridge.completeTurn(WORK_ITEM_ID);
    const second = say(bridge, 'Two.');
    bridge.completeTurn(WORK_ITEM_ID);

    expect(metadata(first).usage).toEqual({
      inputTokens: 5000,
      outputTokens: 4,
      totalCostUsd: 0.5,
    });
    expect(Object.keys(metadata(second)).sort()).toEqual([
      'completedAt',
      'items',
      'startedAt',
      'turnId',
    ]);
  });

  it('expires a parked plan and leaves plan mode', () => {
    const bridge = newBridge();
    const modes: PlanMode[] = [];
    bridge.setOnPlanModeChange((mode) => modes.push(mode));
    bridge.handlePlanRequest(WORK_ITEM_ID, {
      type: 'plan_request',
      requestId: 'plan-1',
      plan: '1. Look',
      entries: [{ text: 'Look', status: 'pending' }],
    });
    const turnId = bridge.getLiveTurnSnapshot()?.turnId;
    if (!turnId) throw new Error('turn did not start');

    bridge.completeTurn(WORK_ITEM_ID);

    expect(metadata(turnId).items.find((i) => i.kind === 'plan_approval')?.status).toBe('expired');
    expect(modes.at(-1)).toBe('inactive');
  });
});
