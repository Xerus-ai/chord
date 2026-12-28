import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StreamItem } from '@shared/stream-items';
import { ACP_TEST_PROMPTS } from '@main/core/acp/_testing/acp-test-agent';
import { laneEnvWithPathFirst } from '@main/core/acp/_testing/opencode-shim';
import { removeDirSync } from '@main/lib/remove-dir-sync';

/**
 * Stop takes a moment: the agent is told to stop, then waited for. The sender of
 * a message in that moment must hear it did not arrive, and sending it again
 * once the chat has stopped must reach the agent.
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
const { chatMessages, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { getActiveSession, getActiveSessions } = await import(
  '@main/core/work-items/active-sessions'
);
const { stopSession } = await import('@main/core/work-items/session-service');
const { startAcpTestChat, turnOffArtifactTools } = await import(
  '@main/core/acp/_testing/acp-test-chat'
);
const { sendMessageToAgent } = await import('./send-to-agent');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-send-stopping-')));

beforeAll(async () => {
  execFileSync('git', ['init', '--quiet', root]);
  await turnOffArtifactTools();
  await db.insert(repos).values({ id: 'r', alias: 'repo', path: root });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    ['targeted', 'default'].flatMap((id) =>
      getActiveSessions(`wi-${id}`).map((session) => stopSession(session.sessionId))
    )
  );
});

afterAll(() => {
  removeDirSync(root);
});

/** A work item whose chat is in the middle of a turn. */
async function startBusyChat(id: string): Promise<string> {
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
  await startAcpTestChat(root, {
    sessionId: id,
    workItemId,
    initialPrompt: ACP_TEST_PROMPTS.runUntilCancelled,
  });
  // The resumed run finds the same agent on the PATH.
  for (const [name, value] of Object.entries(laneEnvWithPathFirst(join(root, `${id}-bin`)))) {
    vi.stubEnv(name, value);
  }
  await vi.waitFor(() => expect(getActiveSession(id)?.bridge?.hasTurnInFlight()).toBe(true));
  return workItemId;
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
    const workItemId = await startBusyChat(id);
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
