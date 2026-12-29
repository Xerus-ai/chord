import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StreamItem } from '@shared/stream-items';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import {
  CODEX_TEST_PROMPTS,
  readCodexTestPrompts,
  writeCodexTestServer,
  type CodexTestServer,
} from './_testing/codex-test-server';

/**
 * What becomes of messages sent during a Codex turn, driven the way the app
 * drives it: `startSession` launches a real process speaking the app-server
 * protocol, `sendInput` delivers each message, and what the user sees is the
 * turns stored for the chat.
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
const { agentSessions, chatMessages, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { getActiveSession } = await import('@main/core/work-items/active-sessions');
const { waitForSessionExit } = await import('@main/core/work-items/session-exit-waiters');
const { sendInput, startSession, stopSession } = await import(
  '@main/core/work-items/session-service'
);
const { turnOffArtifactTools } = await import('@main/core/acp/_testing/acp-test-chat');

const WORK_ITEM_ID = 'wi-codex-queue';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-codex-queue-')));
const exits: Promise<unknown>[] = [];
const started: string[] = [];
let server: CodexTestServer;

beforeAll(async () => {
  // `codex` is found on this process's PATH, once for all sessions.
  const bin = join(root, 'bin');
  mkdirSync(bin);
  server = writeCodexTestServer(bin, 'codex');
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
  await turnOffArtifactTools();
  await db.insert(repos).values({ id: 'r-codex', alias: 'repo', path: root });
  await db
    .insert(workItems)
    .values({ id: WORK_ITEM_ID, repoId: 'r-codex', repoPath: root, name: 'Codex chat' });
  await db
    .insert(workItemWorktrees)
    .values({ id: `lane-${WORK_ITEM_ID}`, workItemId: WORK_ITEM_ID, path: root, isPrimary: 1 });
});

afterEach(async () => {
  await Promise.all(started.splice(0).map((sessionId) => stopSession(sessionId)));
  // The servers run in `root`; Windows cannot remove the folder before they exit.
  await Promise.all(exits.splice(0));
});

afterAll(() => {
  vi.unstubAllEnvs();
  removeDirSync(root);
});

async function startChat(sessionId: string): Promise<void> {
  const lane = join(root, sessionId);
  mkdirSync(lane);
  await db.insert(agentSessions).values({
    id: sessionId,
    workItemId: WORK_ITEM_ID,
    kind: 'chat',
    agentProviderId: 'codex',
    status: 'active',
  });
  await startSession(sessionId, WORK_ITEM_ID, {
    cwd: lane,
    providerId: 'codex',
    kind: 'chat',
    taskEnvVars: { CODEX_HOME: join(root, `${sessionId}-home`) },
  });
  started.push(sessionId);
  exits.push(waitForSessionExit(sessionId, 10_000));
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

function neverGot(count: number): string {
  return `error: Messages sent during this turn that the agent never got: ${count}. Send them again.`;
}

describe('messages sent during a Codex turn', () => {
  it('are reported when Codex dies in that turn', async () => {
    await startChat('dies');
    sendInput('dies', CODEX_TEST_PROMPTS.crash);
    sendInput('dies', 'fix the footer');
    sendInput('dies', 'and the header');

    await vi.waitFor(() =>
      expect(finishedTurns('dies')).toEqual([
        ['about to crash', neverGot(2), 'error: Agent process exited with code 1'],
      ])
    );
  });

  it('are reported by the time Stop returns, and never start a turn', async () => {
    await startChat('stops');
    sendInput('stops', CODEX_TEST_PROMPTS.runUntilInterrupted);
    sendInput('stops', 'use the other colour');
    await vi.waitFor(() => expect(getActiveSession('stops')?.bridge?.hasTurnInFlight()).toBe(true));

    await stopSession('stops');

    expect(finishedTurns('stops')).toEqual([['working'], [neverGot(1)]]);
    await Promise.all(exits);
    expect(readCodexTestPrompts(server)).not.toContain('use the other colour');
    // Once: the exit that follows has nothing more to say.
    expect(finishedTurns('stops')).toEqual([['working'], [neverGot(1)]]);
  });

  it('are reported, not sent on, when Codex breaks its protocol', async () => {
    await startChat('breaks');
    sendInput('breaks', CODEX_TEST_PROMPTS.breakProtocol);
    sendInput('breaks', 'rename the button');

    await vi.waitFor(() => expect(finishedTurns('breaks').flat()).toContain(neverGot(1)));
    expect(readCodexTestPrompts(server)).not.toContain('rename the button');
  });

  it('still reach Codex after the user cancels the turn', async () => {
    await startChat('cancels');
    sendInput('cancels', CODEX_TEST_PROMPTS.runUntilInterrupted);
    sendInput('cancels', CODEX_TEST_PROMPTS.answer);
    const session = getActiveSession('cancels');
    await vi.waitFor(() => expect(session?.bridge?.hasTurnInFlight()).toBe(true));

    await session?.chatHandle?.interrupt();

    await vi.waitFor(() => expect(finishedTurns('cancels')).toEqual([['working'], ['answer']]));
  });
});
