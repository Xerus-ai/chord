import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACP_TEST_PROMPTS,
  isProcessRunning,
  readAcpTestAgentLog,
  readAcpTestAgentPids,
  type AcpTestAgent,
  type AcpTestAgentFailure,
} from '@main/core/acp/_testing/acp-test-agent';
import type { AcpTestChat } from '@main/core/acp/_testing/acp-test-chat';
import { removeDirSync } from '@main/lib/remove-dir-sync';

/**
 * A stop that lands while the agent is still launching, on a real agent
 * process: whoever stops the chat hears it is stopped once that agent is gone,
 * and the chat can be started again.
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
const { agentSessions, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { getActiveSession } = await import('./active-sessions');
const { sendInput, stopSession } = await import('./session-service');
const { addAcpTestChat, turnOffArtifactTools } = await import(
  '@main/core/acp/_testing/acp-test-chat'
);

const WORK_ITEM_ID = 'wi-stop-launch';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-stop-launch-')));
const added: string[] = [];

beforeAll(async () => {
  await turnOffArtifactTools();
  await db.insert(repos).values({ id: 'r-stop', alias: 'repo', path: root });
  await db
    .insert(workItems)
    .values({ id: WORK_ITEM_ID, repoId: 'r-stop', repoPath: root, name: 'Stop during launch' });
  await db
    .insert(workItemWorktrees)
    .values({ id: `lane-${WORK_ITEM_ID}`, workItemId: WORK_ITEM_ID, path: root, isPrimary: 1 });
});

afterEach(async () => {
  await Promise.all(added.splice(0).map((sessionId) => stopSession(sessionId)));
});

afterAll(() => {
  removeDirSync(root);
});

/** A real agent takes a while to launch on a loaded machine; its teardown is short. */
const LAUNCH_WAIT = { interval: 5, timeout: 10_000 };

function addChat(sessionId: string, failOn?: AcpTestAgentFailure): Promise<AcpTestChat> {
  added.push(sessionId);
  return addAcpTestChat(root, { sessionId, workItemId: WORK_ITEM_ID, failOn });
}

/** The launch came up, and its agent is gone. */
function expectLaunchedAndGone(agent: AcpTestAgent): void {
  expect(existsSync(agent.pidFile)).toBe(true);
  expect(isProcessRunning(readAcpTestAgentPids(agent).agent)).toBe(false);
}

function receivedPrompts(agent: AcpTestAgent): string[] {
  return readAcpTestAgentLog(agent)
    .filter((message) => message.method === 'session/prompt')
    .map((message) => (message.params?.prompt as { text: string }[])[0].text);
}

function rowStatus(sessionId: string): string | undefined {
  return db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId))
    .get()?.status;
}

describe('a stop that lands while the agent launches', () => {
  it('resolves once the launched agent is gone', async () => {
    const { agent, start } = await addChat('first');
    const launching = start(ACP_TEST_PROMPTS.runUntilCancelled);

    await stopSession('first');

    expectLaunchedAndGone(agent);
    expect(getActiveSession('first')).toBeUndefined();
    expect(rowStatus('first')).toBe('suspended');
    await launching;
  });

  it('keeps a second Stop waiting for the same end of the agent', async () => {
    const { agent, start } = await addChat('second');
    // Has to be killed, so its teardown lasts long enough to stop again in.
    const launching = start(ACP_TEST_PROMPTS.outliveClose);
    const first = stopSession('second');
    await vi.waitFor(() => expect(getActiveSession('second')).toBeDefined(), LAUNCH_WAIT);

    await stopSession('second');

    expectLaunchedAndGone(agent);
    expect(getActiveSession('second')).toBeUndefined();
    await Promise.all([first, launching]);
  });

  it('leaves the chat startable: the next start runs one agent the app can reach', async () => {
    const { agent, start } = await addChat('again');
    const launching = start(ACP_TEST_PROMPTS.outliveClose);
    const stopped = stopSession('again');
    await vi.waitFor(() => expect(getActiveSession('again')).toBeDefined(), LAUNCH_WAIT);
    const interrupted = readAcpTestAgentPids(agent).agent;

    await start('hello');
    expect(isProcessRunning(interrupted)).toBe(false);
    await Promise.all([launching, stopped]);

    expect(sendInput('again', 'still there?')).toBe(true);
    await vi.waitFor(() => expect(receivedPrompts(agent).at(-1)).toBe('still there?'));
    const restarted = readAcpTestAgentPids(agent).agent;
    await stopSession('again');
    expect(isProcessRunning(restarted)).toBe(false);
  });

  it('runs a start asked for before the launch ended, once the stop is done', async () => {
    const { agent, start } = await addChat('waits');
    const launching = start(ACP_TEST_PROMPTS.runUntilCancelled);
    const stopped = stopSession('waits');

    await start('hello');
    await Promise.all([launching, stopped]);

    await vi.waitFor(() =>
      expect(receivedPrompts(agent)).toEqual([ACP_TEST_PROMPTS.runUntilCancelled, 'hello'])
    );
    expect(sendInput('waits', 'still there?')).toBe(true);
  });

  it('cancels a start that was waiting for it when the user stops again', async () => {
    const { agent, start } = await addChat('cancels');
    const launching = start(ACP_TEST_PROMPTS.outliveClose);
    const stopped = stopSession('cancels');
    const waiting = Promise.allSettled([start('hello')]);

    await stopSession('cancels');
    await Promise.all([launching, stopped]);
    // Said, not passed over: its sender would take the message for delivered.
    expect(await waiting).toMatchObject([
      { status: 'rejected', reason: { message: expect.stringContaining('stopped again') } },
    ]);

    expectLaunchedAndGone(agent);
    expect(receivedPrompts(agent)).toEqual([ACP_TEST_PROMPTS.outliveClose]);
    expect(getActiveSession('cancels')).toBeUndefined();
  });

  it('does not hang on a launch that does, and still ends its agent when it comes up', async () => {
    const { agent, start } = await addChat('hangs');
    writeFileSync(agent.holdFile, '');
    const launching = start(ACP_TEST_PROMPTS.runUntilCancelled);

    await stopSession('hangs');
    await expect(start('hello')).rejects.toThrow('still starting');

    rmSync(agent.holdFile);
    await launching;
    expectLaunchedAndGone(agent);
    expect(getActiveSession('hangs')).toBeUndefined();
  });

  it('leaves a second start during a launch nobody stopped to the first', async () => {
    const { agent, start } = await addChat('twice');

    await Promise.all([start('hello'), start('hello')]);

    await vi.waitFor(() => expect(receivedPrompts(agent)).toEqual(['hello']));
    expect(sendInput('twice', 'still there?')).toBe(true);
  });

  it('resolves when the launch fails, and the start says why it failed', async () => {
    const { agent, start } = await addChat('fails', 'session/new');
    const launch = Promise.allSettled([start('hello')]);

    await stopSession('fails');

    expectLaunchedAndGone(agent);
    expect(await launch).toMatchObject([
      { status: 'rejected', reason: { message: expect.stringContaining('session/new') } },
    ]);
    expect(getActiveSession('fails')).toBeUndefined();
  });
});
