import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isProcessRunning, writeAcpTestAgent } from '@main/core/acp/_testing/acp-test-agent';
import { laneEnvWithPathFirst, writeOpencodeShim } from '@main/core/acp/_testing/opencode-shim';

/**
 * Removing a lane stops its sessions first and records the removal last. A
 * message sent in between must not restart the agent in the folder that is
 * going away (devstation-tv8n.275), and an agent still launching when the
 * removal starts must be gone before the folder is. Real repository, real
 * lanes, a real agent process; Electron's keychain and the database are the
 * substitutes the other lane suites use.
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
const { agentSessions, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { addLane, createLaneRepo, insertRepoAndItems, readLaneRow, removeLaneRepo } = await import(
  '@main/core/lane-runs/_testing/lane-run-fixture'
);
const { turnOffArtifactTools } = await import('@main/core/acp/_testing/acp-test-chat');
const { withWorktreeLock } = await import('@main/core/git/worktree-lock');
const { getActiveSession, listActiveSessions } = await import(
  '@main/core/work-items/active-sessions'
);
const { startSession, startShellSession, stopSession } = await import(
  '@main/core/work-items/session-service'
);
const { sendMessageToAgent } = await import('@main/core/chat-messages/send-to-agent');
const { agentSessionsController } = await import('@main/core/agent-sessions/controller');
const { resumeAgentSession } = await import('@main/core/agent-sessions/resume-agent-session');
const { deleteWorkItem } = await import('@main/core/work-items/work-item-crud');
const { archiveWorktree } = await import('./archive-worktree');
const { deleteWorktree } = await import('./delete-worktree');

const ITEM = 'item-a';
const PRIMARY = 'lane-a';
const LANE = 'lane-a2';
const CHAT = 'chat-1';

let repo: Awaited<ReturnType<typeof createLaneRepo>>;
let lane: string;
let startsFile: string;

/** The agent processes started in a lane so far, by pid. */
function agentsStartedIn(folder: string): number[] {
  return readFileSync(startsFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { pid: number; cwd: string })
    .filter(({ cwd }) => cwd === folder)
    .map(({ pid }) => pid);
}

/** The test agent on the PATH, noting where each process starts and answering after `delayMs`. */
function installAgent(delayMs: number): void {
  const agent = writeAcpTestAgent(repo.root, `agent-${delayMs}`, null);
  const script = path.join(repo.root, `noting-agent-${delayMs}.cjs`);
  writeFileSync(
    script,
    [
      `require('node:fs').appendFileSync(${JSON.stringify(startsFile)},`,
      "  JSON.stringify({ pid: process.pid, cwd: process.cwd() }) + '\\n');",
      `setTimeout(() => require(${JSON.stringify(agent.script)}), ${delayMs});`,
    ].join('\n')
  );
  const bin = writeOpencodeShim(path.join(repo.root, `bin-${delayMs}`), script);
  for (const [name, value] of Object.entries(laneEnvWithPathFirst(bin))) vi.stubEnv(name, value);
}

const send = () => sendMessageToAgent({ workItemId: ITEM, sessionId: CHAT, content: 'go on' });

function putChatOn(worktreeId: string): void {
  db.update(agentSessions).set({ worktreeId }).where(eq(agentSessions.id, CHAT)).run();
}

/**
 * Starts `remove` and runs `during` once the lane's chat has been stopped and
 * before its checkout is removed: the removal is kept waiting for its turn on
 * the repository.
 */
async function inRemovalWindow<T, R>(
  remove: () => Promise<R>,
  during: () => Promise<T>
): Promise<{ seen: T; removed: R }> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held: Promise<void> = Promise.resolve();
  await new Promise<void>((resolve) => {
    held = withWorktreeLock({ repoPaths: [repo.repoDir] }, () => {
      resolve();
      return released;
    });
  });
  const removing = remove();
  try {
    await vi.waitFor(() => expect(getActiveSession(CHAT)).toBeUndefined(), { timeout: 10_000 });
    const seen = await during();
    expect(existsSync(lane)).toBe(true);
    release();
    return { seen, removed: await removing };
  } finally {
    release();
    // Both over before the next test; the failure to report is the one thrown above.
    await Promise.allSettled([held, removing]);
  }
}

beforeAll(async () => {
  await turnOffArtifactTools();
});

beforeEach(async () => {
  db.delete(agentSessions).run();
  db.delete(workItemWorktrees).run();
  db.delete(workItems).run();
  db.delete(repos).run();
  repo = await createLaneRepo('chord-start-during-removal-');
  startsFile = path.join(repo.root, 'starts.jsonl');
  appendFileSync(startsFile, '');
  insertRepoAndItems(repo.repoDir, [ITEM]);
  db.update(workItems).set({ agentProvider: 'opencode', provisionStatus: 'ready' }).run();
  await addLane({ repo, laneId: PRIMARY, workItemId: ITEM, dir: 'a' });
  lane = await addLane({ repo, laneId: LANE, workItemId: ITEM, dir: 'a2', isPrimary: false });
  db.insert(agentSessions)
    .values({
      id: CHAT,
      workItemId: ITEM,
      kind: 'chat',
      agentProviderId: 'opencode',
      worktreeId: LANE,
      status: 'active',
    })
    .run();
  installAgent(0);
});

afterEach(async () => {
  await Promise.all(listActiveSessions().map((session) => stopSession(session.sessionId)));
  vi.unstubAllEnvs();
  await removeLaneRepo(repo);
});

const refused = { success: false, error: { type: 'worktree_archived' } };

describe('a message sent after a removal stopped the chat and before it is recorded', () => {
  it('is refused while the lane is archived, and starts nothing in its folder', async () => {
    expect(await send()).toMatchObject({ success: true });
    const before = agentsStartedIn(lane);
    expect(before.length).toBeGreaterThan(0);

    const { seen, removed } = await inRemovalWindow(() => archiveWorktree(LANE), send);

    expect(seen).toMatchObject(refused);
    expect(removed.success).toBe(true);
    expect(agentsStartedIn(lane)).toEqual(before);
    expect(getActiveSession(CHAT)).toBeUndefined();
    expect(existsSync(lane)).toBe(false);
    // Archived now, for good.
    expect(await send()).toMatchObject(refused);
  });

  it('is refused while the lane is deleted', async () => {
    expect(await send()).toMatchObject({ success: true });
    const before = agentsStartedIn(lane);

    const { seen, removed } = await inRemovalWindow(() => deleteWorktree(LANE), send);

    expect(seen).toMatchObject(refused);
    expect(removed.success).toBe(true);
    expect(agentsStartedIn(lane)).toEqual(before);
    expect(readLaneRow(LANE)).toBeUndefined();
  });

  it('is refused while its whole work item is deleted, on the primary lane too', async () => {
    putChatOn(PRIMARY);
    expect(await send()).toMatchObject({ success: true });

    const { seen, removed } = await inRemovalWindow(
      () => deleteWorkItem(ITEM),
      async () => [
        await send(),
        await sendMessageToAgent({ workItemId: ITEM, content: 'to whoever listens' }),
      ]
    );

    expect(seen).toMatchObject([refused, refused]);
    expect(removed.success).toBe(true);
    expect(listActiveSessions()).toEqual([]);
    expect(existsSync(lane)).toBe(false);
  });
});

describe('any other start in a lane being archived', () => {
  it('is refused: resume, a new terminal, and a start that read the lane earlier', async () => {
    expect(await send()).toMatchObject({ success: true });
    const before = agentsStartedIn(lane);
    const shell = { id: 'bash' as const, label: 'Bash', command: 'bash', args: [] };

    const { seen } = await inRemovalWindow(
      () => archiveWorktree(LANE),
      async () => {
        const resumed = await resumeAgentSession(CHAT);
        const terminal = await agentSessionsController.createShellTerminal({
          workItemId: ITEM,
          shell: 'bash',
          worktreeId: LANE,
        });
        expect(() => startShellSession(CHAT, ITEM, { cwd: lane, shell, taskEnvVars: {} })).toThrow(
          'worktree'
        );
        db.update(agentSessions).set({ status: 'active' }).run();
        await expect(
          startSession(CHAT, ITEM, {
            cwd: lane,
            providerId: 'opencode',
            kind: 'chat',
            taskEnvVars: {},
          })
        ).rejects.toThrow('worktree');
        return [resumed, terminal];
      }
    );

    expect(seen).toMatchObject([refused, refused]);
    expect(agentsStartedIn(lane)).toEqual(before);
    // The refused start had been noted as active; nothing runs, so it reads as stopped.
    const [row] = db.select().from(agentSessions).where(eq(agentSessions.id, CHAT)).all();
    expect(row.status).toBe('suspended');
  });
});

describe('an agent still launching when its lane is archived', () => {
  it('is gone by the time the checkout is', async () => {
    installAgent(1_000);
    const sending = send();
    await vi.waitFor(() => expect(agentsStartedIn(lane)).not.toEqual([]), { timeout: 10_000 });
    expect(getActiveSession(CHAT)).toBeUndefined();

    const removed = await archiveWorktree(LANE);

    expect(removed.success).toBe(true);
    expect(agentsStartedIn(lane).filter(isProcessRunning)).toEqual([]);
    expect(existsSync(lane)).toBe(false);
    await sending;
    expect(getActiveSession(CHAT)).toBeUndefined();
  });

  it('is gone too when it launches for longer than a stopped agent gets to exit', async () => {
    installAgent(7_000);
    const sending = send();
    await vi.waitFor(() => expect(agentsStartedIn(lane)).not.toEqual([]), { timeout: 10_000 });

    const removed = await archiveWorktree(LANE);

    expect(removed.success).toBe(true);
    expect(agentsStartedIn(lane).filter(isProcessRunning)).toEqual([]);
    expect(existsSync(lane)).toBe(false);
    await sending;
  });
});

describe('a removal that fails', () => {
  it('leaves the lane able to start its chat again', async () => {
    // Without its .git file the checkout has no HEAD to snapshot, so Archive throws.
    rmSync(path.join(lane, '.git'));
    await expect(archiveWorktree(LANE)).rejects.toThrow();
    expect(readLaneRow(LANE).archivedAt).toBeNull();

    expect(await send()).toMatchObject({ success: true });
    expect(getActiveSession(CHAT)).toBeDefined();
  });
});
