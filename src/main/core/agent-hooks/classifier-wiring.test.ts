/**
 * An agent without hooks (Cursor here) is read from its terminal output. The bug this catches
 * (devstation-tv8n.215): its approval prompt reached the renderer but not main's own record, so
 * main's next snapshot said nobody was waiting and the needs-input dot went out.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { agentEventChannel, type AgentEventEnvelope } from '@shared/events/agentEvents';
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
const { events } = await import('@main/lib/events');

const emit = vi.spyOn(events, 'emit');

const REF = { sessionId: 's-cursor', workItemId: 'wi-cursor', worktreeId: 'wt-cursor' };

beforeAll(async () => {
  await db.insert(repos).values({ id: 'r-cursor', alias: 'chord', path: '/tmp/chord' });
  await db
    .insert(workItems)
    .values({ id: REF.workItemId, repoId: 'r-cursor', repoPath: '/tmp/chord', name: 'Cursor' });
  await db
    .insert(workItemWorktrees)
    .values({ id: REF.worktreeId, workItemId: REF.workItemId, path: '/tmp/chord', isPrimary: 1 });
  await db
    .insert(agentSessions)
    .values({ id: REF.sessionId, workItemId: REF.workItemId, kind: 'terminal', status: 'active' });
});

beforeEach(() => {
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

const idleNotices = () =>
  emit.mock.calls.filter(
    ([channel, data]) =>
      channel === agentEventChannel &&
      (data as AgentEventEnvelope).event.payload.notificationType === 'idle_prompt'
  ).length;

const waiting = () =>
  collectLiveSessionStatus([{ ...REF, providerId: 'cursor', kind: 'terminal', mode: 'pty' }])
    .pendingInput;

it('main reports a prompt read from the terminal until the agent moves on', () => {
  const terminal = createTerminal();
  wireAgentClassifier({
    pty: terminal.pty,
    providerId: 'cursor',
    projectId: 'r-cursor',
    taskId: REF.workItemId,
    conversationId: REF.sessionId,
  });

  terminal.print('Allow this command: npm test?');
  vi.advanceTimersByTime(3000);
  expect(waiting()).toEqual([REF]);

  // Past the classifier's cooldown, back at Cursor's own input line.
  vi.advanceTimersByTime(10_000);
  terminal.print(`${'done '.repeat(120)}Add a follow-up`);
  vi.advanceTimersByTime(3000);
  expect(waiting()).toEqual([]);
});

/**
 * Seconds after an event the classifier holds back the next one. A prompt answered, or asked, in
 * that time has no later output to correct the record, so holding it back left the dot wrong.
 */
it('a prompt answered or asked right after another event is not held back', () => {
  const terminal = createTerminal();
  wireAgentClassifier({
    pty: terminal.pty,
    providerId: 'cursor',
    projectId: 'r-cursor',
    taskId: REF.workItemId,
    conversationId: REF.sessionId,
  });
  const settleAfter = (output: string) => {
    terminal.print(output);
    vi.advanceTimersByTime(3000);
    return waiting();
  };

  expect(settleAfter('Allow this command: npm test?')).toEqual([REF]);
  expect(settleAfter(`${'done '.repeat(120)}Add a follow-up`)).toEqual([]);
  expect(settleAfter('Allow this command: npm install?')).toEqual([REF]);
  // Output that says nothing about the agent's state has still pushed the prompt away.
  expect(settleAfter('building '.repeat(80))).toEqual([]);
});

/** The bug: noticing that the prompt was answered held back the agent's finish, its last output. */
it('an agent that finishes right after its prompt was answered still reports it', () => {
  const terminal = createTerminal();
  wireAgentClassifier({
    pty: terminal.pty,
    providerId: 'cursor',
    projectId: 'r-cursor',
    taskId: REF.workItemId,
    conversationId: REF.sessionId,
  });

  terminal.print('Allow this command: npm test?');
  vi.advanceTimersByTime(30_000);
  terminal.print('building '.repeat(80));
  vi.advanceTimersByTime(3000);
  expect(waiting()).toEqual([]);

  const before = idleNotices();
  terminal.print('Add a follow-up');
  vi.advanceTimersByTime(60_000);
  expect(idleNotices() - before).toBe(1);
});
