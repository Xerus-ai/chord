import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeAcpTestAgent } from '@main/core/acp/_testing/acp-test-agent';
import { laneEnvWithPathFirst, writeOpencodeShim } from '@main/core/acp/_testing/opencode-shim';
import type { AskScriptApproval } from '@main/core/workspaces/ask-script-approval';

/**
 * The ways into a lane being removed that a message does not take: a new
 * session or a resume that lands in the primary without naming it, a crashed
 * chat's own restart, and an approval answered once the lane is deleted (QA of
 * devstation-tv8n.275). Real repository, lanes and agent processes; Electron's
 * keychain and the database are the usual substitutes.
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
const { addLane, createLaneRepo, git, insertRepoAndItems, removeLaneRepo } = await import(
  '@main/core/lane-runs/_testing/lane-run-fixture'
);
const { turnOffArtifactTools } = await import('@main/core/acp/_testing/acp-test-chat');
const { agentSessionsController } = await import('@main/core/agent-sessions/controller');
const { resumeAgentSession } = await import('@main/core/agent-sessions/resume-agent-session');
const { sendMessageToAgent } = await import('@main/core/chat-messages/send-to-agent');
const { listActiveSessions } = await import('@main/core/work-items/active-sessions');
const { stopSession } = await import('@main/core/work-items/session-service');
const { stopWorktreeSessions } = await import('@main/core/work-items/stop-checkout-sessions');
const { deleteWorktree } = await import('./delete-worktree');
const { resolveAgentStartApproval } = await import('./lane-agent-start');
const { LaneClosedError, whileRemovingLanes } = await import('./lane-removal');

const ITEM = 'item-a';
const PRIMARY = 'lane-a';
const LANE = 'lane-a2';
const CHAT = 'chat-1';

let repo: Awaited<ReturnType<typeof createLaneRepo>>;
let pidsFile: string;

/** The agent processes started so far. */
function agentPids(): number[] {
  return readFileSync(pidsFile, 'utf8').split('\n').filter(Boolean).map(Number);
}

const sessionRows = () => db.select().from(agentSessions).all();

beforeAll(async () => {
  await turnOffArtifactTools();
});

beforeEach(async () => {
  db.delete(agentSessions).run();
  db.delete(workItemWorktrees).run();
  db.delete(workItems).run();
  db.delete(repos).run();
  repo = await createLaneRepo('chord-closed-lane-starts-');
  // Claude config that runs code: a Claude start in a lane asks about it.
  writeFileSync(
    path.join(repo.repoDir, '.mcp.json'),
    JSON.stringify({ mcpServers: { db: { command: 'node' } } })
  );
  await git(['add', '.mcp.json'], repo.repoDir);
  await git(['commit', '-m', 'mcp'], repo.repoDir);
  insertRepoAndItems(repo.repoDir, [ITEM]);
  db.update(workItems).set({ agentProvider: 'opencode', provisionStatus: 'ready' }).run();
  await addLane({ repo, laneId: PRIMARY, workItemId: ITEM, dir: 'a' });
  await addLane({ repo, laneId: LANE, workItemId: ITEM, dir: 'a2', isPrimary: false });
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

  pidsFile = path.join(repo.root, 'pids.txt');
  appendFileSync(pidsFile, '');
  const agent = writeAcpTestAgent(repo.root, 'agent', null);
  const script = path.join(repo.root, 'noting-agent.cjs');
  writeFileSync(
    script,
    [
      `require('node:fs').appendFileSync(${JSON.stringify(pidsFile)}, process.pid + '\\n');`,
      `require(${JSON.stringify(agent.script)});`,
    ].join('\n')
  );
  const bin = writeOpencodeShim(path.join(repo.root, 'bin'), script);
  for (const [name, value] of Object.entries(laneEnvWithPathFirst(bin))) vi.stubEnv(name, value);
});

afterEach(async () => {
  await Promise.all(listActiveSessions().map((session) => stopSession(session.sessionId)));
  vi.unstubAllEnvs();
  await removeLaneRepo(repo);
});

const refused = { success: false, error: { type: 'worktree_archived' } };

describe('the primary lane being removed, for a caller that names no lane', () => {
  it('takes no new chat, and keeps no row of one', async () => {
    await whileRemovingLanes([PRIMARY], async () => {
      const created = await agentSessionsController.create({
        workItemId: ITEM,
        kind: 'chat',
        agentProviderId: 'opencode',
      });
      expect(created).toMatchObject(refused);
    });
    expect(sessionRows().map((row) => row.id)).toEqual([CHAT]);
  });

  it('resumes no session that has no lane of its own', async () => {
    db.update(agentSessions).set({ worktreeId: null, status: 'suspended' }).run();

    await whileRemovingLanes([PRIMARY], async () => {
      expect(await resumeAgentSession(CHAT)).toMatchObject(refused);
    });
    expect(agentPids()).toEqual([]);
  });
});

describe("a crashed chat's restart", () => {
  it('is cancelled when the sessions of its lane are stopped', async () => {
    const sent = await sendMessageToAgent({ workItemId: ITEM, sessionId: CHAT, content: 'go on' });
    expect(sent).toMatchObject({ success: true });
    const started = agentPids();
    process.kill(started[started.length - 1], 'SIGKILL');
    await vi.waitFor(() => expect(listActiveSessions()).toEqual([]), {
      timeout: 5_000,
      interval: 5,
    });

    await stopWorktreeSessions(LANE);

    // Past the restart's delay of half a second.
    await sleep(1_000);
    expect(sessionRows().find((row) => row.id === CHAT)?.respawnCount).toBe(0);
    expect(agentPids()).toEqual(started);
  });
});

describe('an agent start waiting for approval', () => {
  it('is refused when the lane was deleted before the answer', async () => {
    let answer: (choice: 'run' | 'skip') => void = () => {};
    let starting: Promise<unknown> = Promise.resolve();
    await new Promise<void>((asked) => {
      const ask: AskScriptApproval = () => {
        asked();
        return new Promise((answered) => {
          answer = answered;
        });
      };
      starting = resolveAgentStartApproval(
        LANE,
        { claudeSession: true, shell: false, platform: process.platform },
        ask
      );
    });
    expect((await deleteWorktree(LANE)).success).toBe(true);
    const lanes = db.select().from(workItemWorktrees).all();
    expect(lanes.map((lane) => lane.id)).toEqual([PRIMARY]);

    answer('skip');

    await expect(starting).rejects.toBeInstanceOf(LaneClosedError);
  });
});
