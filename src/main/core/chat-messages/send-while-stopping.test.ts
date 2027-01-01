import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StreamItem } from '@shared/stream-items';
import {
  ACP_TEST_PROMPTS,
  readAcpTestAgentLog,
  type AcpTestAgent,
} from '@main/core/acp/_testing/acp-test-agent';
import { laneEnvWithPathFirst } from '@main/core/acp/_testing/opencode-shim';
import { removeDirSync } from '@main/lib/remove-dir-sync';

/**
 * Stop takes a moment: the agent is told to stop, then waited for. The sender of
 * a message in that moment must hear it did not arrive, and sending it again
 * once the chat has stopped must reach the agent. A message that waits for a
 * Reset is delivered to the chat as the Reset left it.
 */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  const db = createMigratedTestDb();
  // The room digest runs raw SQL on the handle drizzle holds.
  const { client } = (db as unknown as { session: { client: unknown } }).session;
  return { db, sqlite: client };
});

const { db } = await import('@main/db/client');
const { agentSessions, chatMessages, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { getActiveSession, getActiveSessions } = await import(
  '@main/core/work-items/active-sessions'
);
const { stopSession } = await import('@main/core/work-items/session-service');
const { startAcpTestChat, turnOffArtifactTools } = await import(
  '@main/core/acp/_testing/acp-test-chat'
);
const { recordChatExternalId } = await import('@main/core/work-items/chat-resume-state');
const { sendMessageToAgent } = await import('./send-to-agent');
const { runExclusivePerSession } = await import('./send-locks');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-send-stopping-')));

beforeAll(async () => {
  execFileSync('git', ['init', '--quiet', root]);
  await turnOffArtifactTools();
  await db.insert(repos).values({ id: 'r', alias: 'repo', path: root });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    ['targeted', 'default', 'reset', 'ended'].flatMap((id) =>
      getActiveSessions(`wi-${id}`).map((session) => stopSession(session.sessionId))
    )
  );
});

afterAll(() => {
  removeDirSync(root);
});

/** A work item whose chat is in the middle of a turn. */
async function startBusyChat(id: string): Promise<{ workItemId: string; agent: AcpTestAgent }> {
  const workItemId = `wi-${id}`;
  await db.insert(workItems).values({
    id: workItemId,
    repoId: 'r',
    repoPath: root,
    name: id,
    agentProvider: 'opencode',
    provisionStatus: 'ready',
  });
  await db
    .insert(workItemWorktrees)
    .values({ id: `lane-${id}`, workItemId, path: root, isPrimary: 1 });
  const agent = await startAcpTestChat(root, {
    sessionId: id,
    workItemId,
    initialPrompt: ACP_TEST_PROMPTS.runUntilCancelled,
  });
  // The resumed run finds the same agent on the PATH.
  for (const [name, value] of Object.entries(laneEnvWithPathFirst(join(root, `${id}-bin`)))) {
    vi.stubEnv(name, value);
  }
  await vi.waitFor(() => expect(getActiveSession(id)?.bridge?.hasTurnInFlight()).toBe(true));
  return { workItemId, agent };
}

function answers(workItemId: string): string[] {
  return db
    .select({ metadata: chatMessages.metadata })
    .from(chatMessages)
    .where(eq(chatMessages.workItemId, workItemId))
    .orderBy(asc(chatMessages.createdAtMs))
    .all()
    .flatMap(
      ({ metadata }) => (JSON.parse(metadata ?? '{}') as { items?: StreamItem[] }).items ?? []
    )
    .flatMap((item) => (item.kind === 'text' ? [item.text] : []));
}

describe('a message sent while its chat is being stopped', () => {
  it.each([
    ['targeted', 'targeted'],
    ['default', undefined],
  ])('is refused, and answered when sent again (%s chat)', async (id, sessionId) => {
    const { workItemId } = await startBusyChat(id);
    const send = () => sendMessageToAgent({ workItemId, sessionId, content: 'one more thing' });

    const stopped = stopSession(id);
    expect(await send()).toMatchObject({ success: false, error: { type: 'chat_stopping' } });
    await stopped;
    expect(getActiveSession(id)).toBeUndefined();

    expect(await send()).toMatchObject({ success: true });
    await vi.waitFor(() =>
      expect(answers(workItemId).some((text) => text.includes('one more thing'))).toBe(true)
    );
  });
});

/**
 * Sends to a stopped chat while something else holds its send lock, as a Reset
 * does, and lets `change` alter the chat once the message is waiting.
 */
async function sendWhileLocked(id: string, workItemId: string, change: () => void) {
  let sending: ReturnType<typeof sendMessageToAgent> | undefined;
  await runExclusivePerSession(id, async () => {
    sending = sendMessageToAgent({ workItemId, sessionId: id, content: 'after the wait' });
    await vi.waitFor(() => expect(savedMessageId(workItemId)).toBeDefined());
    change();
  });
  return sending;
}

function savedMessageId(workItemId: string): string | undefined {
  return db
    .select({ id: chatMessages.id, content: chatMessages.content })
    .from(chatMessages)
    .where(eq(chatMessages.workItemId, workItemId))
    .all()
    .find(({ content }) => content === 'after the wait')?.id;
}

function sessionRow(id: string) {
  const [row] = db.select().from(agentSessions).where(eq(agentSessions.id, id)).all();
  return row;
}

describe('a message waiting for its chat', () => {
  it('continues the conversation a Reset bound during the wait', async () => {
    const { workItemId, agent } = await startBusyChat('reset');
    await stopSession('reset');

    const result = await sendWhileLocked('reset', workItemId, () =>
      recordChatExternalId('reset', 'conversation-after-reset')
    );

    expect(result).toMatchObject({ success: true });
    const resumed = readAcpTestAgentLog(agent)
      .filter(({ method }) => method === 'session/resume')
      .map(({ params }) => params?.sessionId);
    expect(resumed).toEqual(['conversation-after-reset']);
    expect(sessionRow('reset').externalSessionId).toBe('conversation-after-reset');
  });

  it('is refused when the chat ended during the wait, and does not start it again', async () => {
    const { workItemId } = await startBusyChat('ended');
    await stopSession('ended');

    const result = await sendWhileLocked('ended', workItemId, () => {
      db.update(agentSessions).set({ status: 'done' }).where(eq(agentSessions.id, 'ended')).run();
    });

    expect(result).toMatchObject({
      success: false,
      error: { type: 'session_done', messageId: savedMessageId(workItemId) },
    });
    expect(getActiveSession('ended')).toBeUndefined();
    expect(sessionRow('ended').status).toBe('done');
  });
});
