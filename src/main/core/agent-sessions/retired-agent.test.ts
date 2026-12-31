import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sessions of an agent Chord no longer runs: starting one is refused with the sentence to show, and
 * a message aimed at one never reaches another agent in its thread.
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
const { agentSessionsController } = await import('./controller');
const { resumeAgentSession } = await import('./resume-agent-session');
const { sendMessageToAgent } = await import('@main/core/chat-messages/send-to-agent');

const LANE = path.resolve('repo');
const REFUSED = {
  success: false,
  error: {
    type: 'agent_retired',
    message:
      'Gemini is no longer supported in Chord. Start a new session with another agent from the + menu.',
  },
};

function seed(itemAgent: string) {
  for (const table of [chatMessages, agentSessions, workItemWorktrees, workItems, repos])
    db.delete(table).run();
  db.insert(repos).values({ id: 'repo-1', path: LANE, alias: 'repo' }).run();
  db.insert(workItems)
    .values({
      id: 'item-1',
      name: 'item',
      repoId: 'repo-1',
      repoPath: LANE,
      provisionStatus: 'ready',
      agentProvider: itemAgent,
    })
    .run();
  db.insert(workItemWorktrees)
    .values({ id: 'lane-1', workItemId: 'item-1', path: LANE, isPrimary: 1 })
    .run();
  for (const kind of ['chat', 'terminal'] as const)
    db.insert(agentSessions)
      .values({
        id: `old-${kind}`,
        workItemId: 'item-1',
        kind,
        agentProviderId: 'gemini',
        communication: 'pty',
        cwd: LANE,
        worktreeId: 'lane-1',
        status: 'suspended',
        createdAt: 1,
        lastActiveAt: 1,
      })
      .run();
}

const send = (args: { sessionId?: string; agentProviderId?: string }) =>
  sendMessageToAgent({ workItemId: 'item-1', content: 'go on', senderName: 'Ada', ...args });

describe('a session of an agent Chord no longer runs', () => {
  beforeEach(() => seed('claude'));

  it('is not resumed', async () => {
    expect(await resumeAgentSession('old-terminal')).toEqual(REFUSED);
  });

  it('takes no message, though the work item has an agent that could answer', async () => {
    expect(await send({ sessionId: 'old-chat' })).toEqual(REFUSED);
    expect(await send({ sessionId: 'old-chat', agentProviderId: 'codex' })).toEqual(REFUSED);
    expect(db.select().from(chatMessages).all()).toEqual([]);
  });
});

describe('a work item created with an agent Chord no longer runs', () => {
  beforeEach(() => seed('gemini'));

  it('says so where a new terminal or message names no other agent', async () => {
    expect(await agentSessionsController.createTerminal({ workItemId: 'item-1' })).toEqual(REFUSED);
    expect(await send({})).toEqual(REFUSED);
    expect(db.select().from(agentSessions).all()).toHaveLength(2);
  });
});
