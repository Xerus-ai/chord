import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';

/**
 * The renderer reads session rows only when it is told they changed
 * (devstation-tv8n.135), so a write nobody announces stays unseen. These are
 * the writes its 5 s poll used to hide: a turn's outcome, and a row written
 * for an agent that then fails to start. Each announcement is recorded with
 * the rows as they read at that moment: one sent before its write would make
 * the renderer re-read the old rows. Only the window transport is replaced.
 */
const announced: { workItemId: string; topic?: string; rows: unknown[] }[] = [];
/** The work item's agent at each announcement: a start records its own there first. */
const agentWhenAnnounced: (string | null)[] = [];
/** The work item's running sessions at each announcement. */
const runningWhenAnnounced: string[][] = [];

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
vi.mock('@main/lib/events', () => ({
  events: {
    emit: (channel: { name: string }, data: { workItemId: string }, topic?: string) => {
      if (channel.name !== 'agent:sessions-changed') return;
      announced.push({ workItemId: data.workItemId, topic, rows: readRows(data.workItemId) });
      agentWhenAnnounced.push(readAgent(data.workItemId));
      runningWhenAnnounced.push(listActiveSessions().map((s) => s.sessionId));
    },
    on: () => () => {},
  },
}));

const { db } = await import('@main/db/client');
const { agentSessions, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { AgentEventBridge } = await import('@main/core/chat-messages/agent-event-bridge');
const { sendMessageToAgent } = await import('@main/core/chat-messages/send-to-agent');
const { listActiveSessions } = await import('@main/core/work-items/active-sessions');
const { startSession } = await import('@main/core/work-items/session-service');
const { detectTerminalShells } = await import('@main/core/terminal-shells/detect-terminal-shells');
const { agentSessionsController } = await import('./controller');
const { turnOffArtifactTools } = await import('@main/core/acp/_testing/acp-test-chat');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-announce-writes-')));
const WORK_ITEM_ID = 'wi-announce';
const gitFolder =
  process.platform === 'win32'
    ? dirname(execFileSync('where.exe', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0])
    : '';

function readRows(workItemId: string) {
  return db
    .select({
      id: agentSessions.id,
      status: agentSessions.status,
      lastTurnStatus: agentSessions.lastTurnStatus,
    })
    .from(agentSessions)
    .where(eq(agentSessions.workItemId, workItemId))
    .all();
}

function readAgent(workItemId: string): string | null {
  const [item] = db.select().from(workItems).where(eq(workItems.id, workItemId)).all();
  return item.agentProvider;
}

beforeAll(async () => {
  execFileSync('git', ['init', '--quiet', root]);
  await turnOffArtifactTools();
  await db.insert(repos).values({ id: 'r', alias: 'repo', path: root });
});

beforeEach(async () => {
  await db.delete(workItems);
  await db.insert(workItems).values({
    id: WORK_ITEM_ID,
    repoId: 'r',
    repoPath: root,
    name: 'Announce',
    agentProvider: 'opencode',
    provisionStatus: 'ready',
  });
  await db
    .insert(workItemWorktrees)
    .values({ id: 'lane', workItemId: WORK_ITEM_ID, path: root, isPrimary: 1 });
  announced.length = 0;
  agentWhenAnnounced.length = 0;
  runningWhenAnnounced.length = 0;
});

afterEach(() => vi.unstubAllEnvs());
afterAll(() => removeDirSync(root));

async function insertChat(id: string, status: string): Promise<void> {
  await db.insert(agentSessions).values({
    id,
    workItemId: WORK_ITEM_ID,
    kind: 'chat',
    agentProviderId: 'opencode',
    worktreeId: 'lane',
    status,
  });
}

/**
 * No agent is on the PATH, so its start fails once the row is written. Windows finds git only
 * there, and a terminal reads its lane with git before its agent starts. One name for the variable:
 * on Windows `Path` is the same one, and restoring it under both would leave it empty.
 */
function withoutAgents(): void {
  const bin = join(root, 'empty-bin');
  mkdirSync(bin, { recursive: true });
  vi.stubEnv('PATH', process.platform === 'win32' ? gitFolder : bin);
}

describe('writes of a session row reach the renderer', () => {
  it("announces a finished turn's outcome, once it can be read", async () => {
    await insertChat('chat-turn', 'active');
    const bridge = new AgentEventBridge('OpenCode');
    bridge.setSessionId('chat-turn');
    bridge.handleAcpUpdate(WORK_ITEM_ID, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Broke.' },
    });
    await db
      .update(agentSessions)
      .set({ lastTurnStatus: 'error' })
      .where(eq(agentSessions.id, 'chat-turn'));

    bridge.completeTurn(WORK_ITEM_ID);

    // The clean turn cleared the last one's error: the rail's "failed" goes with it.
    expect(announced).toEqual([
      {
        workItemId: WORK_ITEM_ID,
        topic: undefined,
        rows: [{ id: 'chat-turn', status: 'active', lastTurnStatus: null }],
      },
    ]);
  });

  it('announces the chat a first message opens, though its agent never starts', async () => {
    withoutAgents();

    const sent = await sendMessageToAgent({ workItemId: WORK_ITEM_ID, content: 'hello' });

    expect(sent.success).toBe(false);
    const [row] = readRows(WORK_ITEM_ID);
    expect(row).toBeDefined();
    expect(announced.at(-1)?.rows).toEqual([row]);
  });

  it('announces the chat a message resumes, though its agent never starts', async () => {
    await insertChat('chat-resumed', 'suspended');
    withoutAgents();

    const sent = await sendMessageToAgent({
      workItemId: WORK_ITEM_ID,
      sessionId: 'chat-resumed',
      content: 'hello again',
    });

    expect(sent.success).toBe(false);
    expect(announced.at(-1)?.rows).toEqual(readRows(WORK_ITEM_ID));
  });

  // A message marks the chat active before its start, which a lane being removed then refuses.
  it('announces a chat that reads as stopped because its lane is being removed', async () => {
    await insertChat('chat-refused', 'active');
    await db.update(workItemWorktrees).set({ archivedAt: 1 });

    await expect(
      startSession('chat-refused', WORK_ITEM_ID, {
        cwd: root,
        providerId: 'opencode',
        kind: 'chat',
        taskEnvVars: {},
      })
    ).rejects.toThrow();

    expect(announced).toEqual([
      {
        workItemId: WORK_ITEM_ID,
        topic: undefined,
        rows: [{ id: 'chat-refused', status: 'suspended', lastTurnStatus: null }],
      },
    ]);
  });

  // Its tab resumes a terminal that is not running, so a row shown before the
  // start would start it a second time.
  it('announces a terminal whose agent could not start, once that start has begun', async () => {
    await db.update(workItems).set({ agentProvider: 'claude' });
    withoutAgents();

    await expect(
      agentSessionsController.createTerminal({
        workItemId: WORK_ITEM_ID,
        agentProviderId: 'opencode',
      })
    ).rejects.toThrow();

    expect(readRows(WORK_ITEM_ID)).toHaveLength(1);
    expect(announced.at(-1)?.rows).toEqual(readRows(WORK_ITEM_ID));
    expect(agentWhenAnnounced).toEqual(['opencode']);
  });
  // Its agent can take seconds to start, and its exit announces the row anyway:
  // only an agent still starting shows that the row was announced by itself.
  it.skipIf(process.platform === 'win32').each([
    ['opens', undefined],
    ['resumes', 'chat-slow'],
  ])('announces the chat a message %s while its agent is still starting', async (_, sessionId) => {
    if (sessionId) await insertChat(sessionId, 'suspended');
    const bin = join(root, 'slow-bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'opencode'), '#!/bin/sh\nexec /bin/sleep 3\n', { mode: 0o755 });
    vi.stubEnv('PATH', bin);

    const sent = sendMessageToAgent({ workItemId: WORK_ITEM_ID, sessionId, content: 'hi' });
    try {
      await vi.waitFor(
        () => expect(announced[0]?.rows).toEqual([expect.objectContaining({ status: 'active' })]),
        1500
      );
    } finally {
      await sent;
    }
  });

  // Announced before it runs, a terminal's tab would mount and resume it: a second start.
  it('announces a shell terminal once, when it is running', async () => {
    const [shell] = detectTerminalShells({ platform: process.platform, env: process.env });
    const created = await agentSessionsController.createShellTerminal({
      workItemId: WORK_ITEM_ID,
      shell: shell.id,
    });
    if (!created.success) throw new Error(`no shell terminal: ${created.error.type}`);
    try {
      expect(announced).toHaveLength(1);
      expect(runningWhenAnnounced).toEqual([[created.data.session.id]]);
    } finally {
      await agentSessionsController.markDone(created.data.session.id);
    }
  });
});
