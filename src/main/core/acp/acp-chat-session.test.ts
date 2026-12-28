import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StreamItem } from '@shared/stream-items';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import {
  ACP_TEST_AGENT_EFFORTS,
  ACP_TEST_AGENT_MODELS,
  ACP_TEST_AGENT_MODES,
  ACP_TEST_PROMPTS,
  readAcpTestAgentLog,
  writeAcpTestAgent,
  type AcpTestAgent,
} from './_testing/acp-test-agent';
import { laneEnvWithPathFirst, writeOpencodeShim } from './_testing/opencode-shim';

/**
 * A running ACP chat, driven the way the app drives it: `startSession`
 * launches a real agent process, `sendInput` delivers each later message, and
 * what the user sees is the turns stored for the chat.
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
const { agentSessions, chatMessages, repos, workItems } = await import(
  '@main/db/schema-work-items'
);
const { getActiveSession } = await import('@main/core/work-items/active-sessions');
const { sendInput, startSession, stopSession } = await import(
  '@main/core/work-items/session-service'
);

const { appSettingsService } = await import('@main/core/settings/settings-service');

const WORK_ITEM_ID = 'wi-acp-chat';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-acp-chat-')));
const started: string[] = [];

beforeAll(async () => {
  // The artifact tools find their server through Electron's `app`.
  await appSettingsService.update('artifacts', {
    ...(await appSettingsService.get('artifacts')),
    enabled: false,
  });
  await db.insert(repos).values({ id: 'r-acp', alias: 'repo', path: root });
  await db
    .insert(workItems)
    .values({ id: WORK_ITEM_ID, repoId: 'r-acp', repoPath: root, name: 'ACP chat' });
});

afterEach(async () => {
  await Promise.all(started.splice(0).map((sessionId) => stopSession(sessionId)));
});

afterAll(() => {
  removeDirSync(root);
});

async function startChat(sessionId: string, initialPrompt?: string): Promise<AcpTestAgent> {
  const lane = join(root, sessionId);
  mkdirSync(lane);
  const agent = writeAcpTestAgent(root, `${sessionId}-agent`, null);
  const bin = writeOpencodeShim(join(root, `${sessionId}-bin`), agent.script);
  await db.insert(agentSessions).values({
    id: sessionId,
    workItemId: WORK_ITEM_ID,
    kind: 'chat',
    agentProviderId: 'opencode',
    status: 'active',
  });
  started.push(sessionId);
  await startSession(sessionId, WORK_ITEM_ID, {
    cwd: lane,
    providerId: 'opencode',
    kind: 'chat',
    initialPrompt,
    taskEnvVars: laneEnvWithPathFirst(bin),
  });
  return agent;
}

/** Each finished turn of the chat as its text and error items, oldest first. */
function finishedTurns(sessionId: string): string[][] {
  return db
    .select({ metadata: chatMessages.metadata })
    .from(chatMessages)
    .where(eq(chatMessages.sessionId, sessionId))
    .orderBy(asc(chatMessages.createdAtMs))
    .all()
    .map(({ metadata }) =>
      (JSON.parse(metadata ?? '{}') as { items: StreamItem[] }).items.flatMap((item) => {
        if (item.kind === 'text') return [item.text];
        return item.kind === 'error' ? [`error: ${item.message}`] : [];
      })
    );
}

function receivedPrompts(agent: AcpTestAgent): string[] {
  return readAcpTestAgentLog(agent)
    .filter((message) => message.method === 'session/prompt')
    .map((message) => (message.params?.prompt as { text: string }[])[0].text);
}

describe('an ACP chat', () => {
  it('ends a follow-up turn the agent fails, and shows why', async () => {
    await startChat('fails', 'hello');
    await vi.waitFor(() => expect(finishedTurns('fails')).toEqual([['answer to hello']]));

    expect(sendInput('fails', ACP_TEST_PROMPTS.fail)).toBe(true);
    await vi.waitFor(() =>
      expect(finishedTurns('fails')).toEqual([
        ['answer to hello'],
        ['starting', 'error: test agent failed the turn'],
      ])
    );
    // What Reset waits for (`reset-plan.ts`).
    expect(getActiveSession('fails')?.bridge?.hasTurnInFlight()).toBe(false);

    sendInput('fails', 'again');
    await vi.waitFor(() => expect(finishedTurns('fails').at(-1)).toEqual(['answer to again']));
  });

  it('holds a message sent mid-turn until the running turn ends', async () => {
    const agent = await startChat('queues', ACP_TEST_PROMPTS.runUntilCancelled);
    const { acpController } = await import('./controller');
    await vi.waitFor(() =>
      expect(getActiveSession('queues')?.bridge?.hasTurnInFlight()).toBe(true)
    );
    sendInput('queues', 'next');
    // Time enough for a message sent straight on to reach the agent.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(receivedPrompts(agent)).toEqual([ACP_TEST_PROMPTS.runUntilCancelled]);

    expect(await acpController.cancelSession(WORK_ITEM_ID)).toMatchObject({ success: true });
    await vi.waitFor(() =>
      expect(finishedTurns('queues')).toEqual([['working'], ['answer to next']])
    );
  });

  it('keeps the partial turn, without an error, when the user stops the session', async () => {
    await startChat('stopped', 'hello');
    await vi.waitFor(() => expect(finishedTurns('stopped')).toHaveLength(1));
    sendInput('stopped', ACP_TEST_PROMPTS.askPermission);
    await vi.waitFor(() =>
      expect(getActiveSession('stopped')?.bridge?.hasTurnInFlight()).toBe(true)
    );
    await stopSession('stopped');
    expect(sendInput('stopped', 'too late')).toBe(false);
    expect(finishedTurns('stopped')).toEqual([['answer to hello'], []]);
  });

  it('ends the turn with an error when the agent dies in it', async () => {
    await startChat('crashes', 'hello');
    await vi.waitFor(() => expect(finishedTurns('crashes')).toHaveLength(1));
    const bridge = getActiveSession('crashes')?.bridge;
    sendInput('crashes', ACP_TEST_PROMPTS.crash);
    await vi.waitFor(() =>
      expect(finishedTurns('crashes').at(-1)).toEqual(['error: ACP connection closed'])
    );
    expect(bridge?.hasTurnInFlight()).toBe(false);
  });

  it('switches the live session to a model with its effort, and to a mode', async () => {
    const agent = await startChat('switches');
    const { chatControlProcedures } = await import(
      '@main/core/agent-sessions/chat-control-procedures'
    );
    const settings = () =>
      readAcpTestAgentLog(agent)
        .filter((message) => message.method === 'session/set_config_option')
        .map(({ params }) => [params?.configId, params?.value]);

    // The effort levels of model-b are unknown until the session runs it.
    await chatControlProcedures.setChatSessionConfig({
      sessionId: 'switches',
      model: ACP_TEST_AGENT_MODELS.other,
      effort: ACP_TEST_AGENT_EFFORTS.other,
    });
    expect(settings()).toEqual([
      ['model', ACP_TEST_AGENT_MODELS.other],
      ['effort', ACP_TEST_AGENT_EFFORTS.other],
    ]);
    expect(getActiveSession('switches')?.launch).toMatchObject({
      model: ACP_TEST_AGENT_MODELS.other,
      effort: ACP_TEST_AGENT_EFFORTS.other,
    });

    await chatControlProcedures.setChatPermissionMode({
      workItemId: WORK_ITEM_ID,
      sessionId: 'switches',
      mode: ACP_TEST_AGENT_MODES.plan,
    });
    expect(settings().at(-1)).toEqual(['mode', ACP_TEST_AGENT_MODES.plan]);
  });
});
