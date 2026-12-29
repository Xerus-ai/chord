/**
 * An agent without hooks (Gemini here) is read from its terminal output. The bug this catches
 * (devstation-tv8n.215): its approval prompt reached the renderer but not main's own record, so
 * main's next snapshot said nobody was waiting and the needs-input dot went out.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Pty } from '@main/core/pty/pty';

vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  // No window, and an OS without notifications.
  return {
    ...electronWithTestKeychain(),
    BrowserWindow: { getAllWindows: () => [] },
    Notification: { isSupported: () => false },
  };
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { db } = await import('@main/db/client');
const { agentSessions, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { collectLiveSessionStatus } = await import('@main/core/agent-sessions/live-session-status');
const { wireAgentClassifier } = await import('./classifier-wiring');

const REF = { sessionId: 's-gemini', workItemId: 'wi-gemini', worktreeId: 'wt-gemini' };

beforeEach(async () => {
  await db.insert(repos).values({ id: 'r-gemini', alias: 'chord', path: '/tmp/chord' });
  await db
    .insert(workItems)
    .values({ id: REF.workItemId, repoId: 'r-gemini', repoPath: '/tmp/chord', name: 'Gemini' });
  await db
    .insert(workItemWorktrees)
    .values({ id: REF.worktreeId, workItemId: REF.workItemId, path: '/tmp/chord', isPrimary: 1 });
  await db
    .insert(agentSessions)
    .values({ id: REF.sessionId, workItemId: REF.workItemId, kind: 'terminal', status: 'active' });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** A terminal whose output the test writes. */
function createTerminal() {
  let print: (data: string) => void = () => {};
  const pty: Pty = {
    write: () => {},
    resize: () => {},
    kill: () => {},
    onData: (handler) => {
      print = handler;
    },
    onExit: () => {},
  };
  return { pty, print: (data: string) => print(data) };
}

const waiting = () =>
  collectLiveSessionStatus([{ ...REF, providerId: 'gemini', kind: 'terminal', mode: 'pty' }])
    .pendingInput;

it('main reports a prompt read from the terminal until the agent moves on', () => {
  const terminal = createTerminal();
  wireAgentClassifier({
    pty: terminal.pty,
    providerId: 'gemini',
    projectId: 'r-gemini',
    taskId: REF.workItemId,
    conversationId: REF.sessionId,
  });

  terminal.print('Action Required: run npm test?');
  vi.advanceTimersByTime(3000);
  expect(waiting()).toEqual([REF]);

  // Past the classifier's cooldown, back at Gemini's own input line.
  vi.advanceTimersByTime(10_000);
  terminal.print(`${'done '.repeat(120)}[INSERT]`);
  vi.advanceTimersByTime(3000);
  expect(waiting()).toEqual([]);
});
