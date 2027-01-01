import type { CloudCommand } from '@chord/protocol';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentQuestion } from '@shared/agent-questions';

/**
 * A pending question as teammates learn of it: the real bridge, the real
 * ledger and the real sync queue. No server is reachable here, so every case
 * also shows the owner's turn going on without one.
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
const { publishedPermissionRequests, syncQueue } = await import('@main/db/schema-sync');
const { agentSessions, repos, workItems } = await import('@main/db/schema-work-items');
const { permissionPublicationService } = await import(
  '@main/core/commands/permission-publication-service'
);
const { executePermissionResponse } = await import('@main/core/commands/command-executors');
const { AgentEventBridge } = await import('./agent-event-bridge');
const { workItemWorktrees } = await import('@main/db/schema-work-items');
const { collectSidebarSummaries } = await import('@main/core/work-items/sidebar-summaries');
const { createClaudePermissionGate } = await import('@main/core/claude-sdk/claude-permission-gate');
const { bridgeSDKEvent } = await import('@main/core/claude-sdk/bridge-sdk-events');

const WORK_ITEM_ID = 'wi-question';
const SESSION_ID = 'session-question';

const questions: AgentQuestion[] = [
  {
    id: 'colour-id',
    header: 'Zebra header',
    question: 'Which zebra colour?',
    options: [{ label: 'Vermilion', description: 'Quokka description' }],
    multiSelect: false,
    allowOther: true,
    secret: false,
  },
  {
    id: 'token-id',
    header: 'Walrus secret',
    question: 'Paste the pangolin token',
    options: [],
    multiSelect: false,
    allowOther: true,
    secret: true,
  },
];
const PRIVATE_TEXT = [
  'Zebra',
  'zebra',
  'Vermilion',
  'Quokka',
  'Walrus',
  'pangolin',
  'narwhal',
  'colour-id',
  'token-id',
];

beforeEach(async () => {
  await db.delete(publishedPermissionRequests);
  await db.delete(syncQueue);
  await db.delete(agentSessions);
  await db.delete(workItems);
  await db.delete(repos);
  await db.insert(repos).values({ id: 'r-1', alias: 'chord', path: '/tmp/chord' });
  await db
    .insert(workItems)
    .values({ id: WORK_ITEM_ID, repoId: 'r-1', repoPath: '/tmp/chord', name: 'Questions' });
  await db.insert(agentSessions).values({
    id: SESSION_ID,
    workItemId: WORK_ITEM_ID,
    kind: 'chat',
    agentProviderId: 'claude',
    status: 'active',
  });
});

function ask(requestId: string) {
  const bridge = new AgentEventBridge('Claude');
  bridge.setSessionId(SESSION_ID);
  bridge.handleQuestionRequest(WORK_ITEM_ID, { type: 'question_request', requestId, questions });
  return bridge;
}

function ledger(requestId: string) {
  return db
    .select()
    .from(publishedPermissionRequests)
    .where(eq(publishedPermissionRequests.requestId, requestId))
    .get();
}

function queued(requestId: string) {
  return db
    .select()
    .from(syncQueue)
    .where(eq(syncQueue.entityId, requestId))
    .all()
    .map((row) => JSON.parse(row.payload) as Record<string, unknown>);
}

function questionStatus(bridge: InstanceType<typeof AgentEventBridge>) {
  const item = bridge.getLiveTurnSnapshot()?.items.find((i) => i.kind === 'question');
  return item?.kind === 'question' ? item.status : undefined;
}

describe('publishing a pending question', () => {
  it('publishes a pending request with nothing of the question in it', () => {
    ask('req-open');

    expect(ledger('req-open')).toMatchObject({
      workItemId: WORK_ITEM_ID,
      sessionId: SESSION_ID,
      status: 'pending',
      options: '[]',
    });
    expect(queued('req-open')).toEqual([
      {
        work_item_id: WORK_ITEM_ID,
        session_id: SESSION_ID,
        tool_name: 'AskUserQuestion',
        input: {},
        options: [],
        status: 'pending',
      },
    ]);
    for (const text of PRIVATE_TEXT) {
      expect(JSON.stringify(queued('req-open'))).not.toContain(text);
    }
  });

  it.each([
    ['answered', { 'colour-id': ['Vermilion'], 'token-id': ['narwhal'] }],
    ['skipped', null],
  ])('retracts it when the question is %s', (_how, answers) => {
    const bridge = ask('req-settle');

    bridge.resolveQuestionItem(WORK_ITEM_ID, 'req-settle', answers);

    expect(ledger('req-settle')?.status).toBe('resolved');
    expect(queued('req-settle')).toEqual([expect.objectContaining({ status: 'resolved' })]);
    for (const text of PRIVATE_TEXT) {
      expect(JSON.stringify(queued('req-settle'))).not.toContain(text);
    }
    expect(questionStatus(bridge)).toBe(answers ? 'answered' : 'dismissed');
  });

  it('retracts a question its turn ends without an answer to', () => {
    const bridge = ask('req-turn-end');

    bridge.completeTurn(WORK_ITEM_ID);

    expect(ledger('req-turn-end')?.status).toBe('expired');
    expect(queued('req-turn-end')).toEqual([expect.objectContaining({ status: 'expired' })]);
  });

  it('keeps an answered question resolved when its turn ends', () => {
    const bridge = ask('req-answered');
    bridge.resolveQuestionItem(WORK_ITEM_ID, 'req-answered', null);

    bridge.completeTurn(WORK_ITEM_ID);

    expect(ledger('req-answered')?.status).toBe('resolved');
  });

  it('retracts it when its session ends', () => {
    ask('req-session-end');

    permissionPublicationService.expireForSession(SESSION_ID);

    expect(ledger('req-session-end')?.status).toBe('expired');
  });

  it('queues no text of a secret question once the finished turn syncs', () => {
    const bridge = ask('req-synced');

    bridge.completeTurn(WORK_ITEM_ID);

    const all = JSON.stringify(db.select().from(syncQueue).all());
    expect(all).toContain('agent_turn');
    expect(all).toContain('Which zebra colour?');
    for (const text of ['Walrus', 'pangolin', 'token-id']) {
      expect(all).not.toContain(text);
    }
  });

  it('retracts a question the agent aborts while its turn goes on', async () => {
    const bridge = new AgentEventBridge('Claude');
    bridge.setSessionId(SESSION_ID);
    const gate = createClaudePermissionGate((event) => bridgeSDKEvent(bridge, WORK_ITEM_ID, event));
    const abort = new AbortController();
    const parked = gate.requestToolPermission(
      'AskUserQuestion',
      { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }] }] },
      { signal: abort.signal, toolUseID: 'tool-1', requestId: 'req-abort' }
    );
    await vi.waitFor(() => expect(ledger('req-abort')?.status).toBe('pending'));

    abort.abort();

    await expect(parked).resolves.toMatchObject({ behavior: 'deny' });
    expect(ledger('req-abort')?.status).toBe('resolved');
    expect(queued('req-abort')).toEqual([expect.objectContaining({ status: 'resolved' })]);
    expect(questionStatus(bridge)).toBe('dismissed');
  });

  it('names a question and a permission apart in the sidebar', async () => {
    await db.insert(workItemWorktrees).values({
      id: 'wt-1',
      workItemId: WORK_ITEM_ID,
      path: '/tmp/chord',
      isPrimary: 1,
    });
    ask('req-sidebar');
    permissionPublicationService.publish({
      workItemId: WORK_ITEM_ID,
      sessionId: SESSION_ID,
      requestId: 'req-bash',
      toolName: 'Bash',
      input: {},
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
    });

    const [summary] = await collectSidebarSummaries([WORK_ITEM_ID]);

    expect(summary.needsYou).toEqual([
      { kind: 'pending_permission', count: 1 },
      { kind: 'pending_question', count: 1 },
    ]);
  });

  it('refuses a permission response for a question', async () => {
    ask('req-teammate');

    const command: CloudCommand = {
      id: 'command-1',
      work_item_id: WORK_ITEM_ID,
      session_id: null,
      issuer_id: 'user-grace',
      kind: 'permission_response',
      payload: { request_id: 'req-teammate', option_id: 'allow_once' },
      status: 'claimed',
      status_reason: null,
      claimed_by_device: 'device-ada',
      claimed_at: '2026-12-31T10:00:01Z',
      acked_at: null,
      expires_at: null,
      created_at: '2026-12-31T10:00:00Z',
      work_item_creator_id: 'user-ada',
      work_item_approval_policy: 'participants',
    };

    await expect(executePermissionResponse(command)).rejects.toThrow('not available');
    expect(ledger('req-teammate')?.status).toBe('pending');
  });
});
