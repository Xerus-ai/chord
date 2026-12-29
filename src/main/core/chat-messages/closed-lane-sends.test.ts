import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeAcpTestAgent } from '@main/core/acp/_testing/acp-test-agent';
import { laneEnvWithPathFirst, writeOpencodeShim } from '@main/core/acp/_testing/opencode-shim';
import type { AskScriptApproval } from '@main/core/workspaces/ask-script-approval';

/**
 * What a closed lane (archived, or being removed) does to the sends around it:
 * a message for no chat in particular still reaches an agent in an open lane,
 * and a launch that was under way when the lane closed starts no process there
 * (review of devstation-tv8n.275). Real repository, lanes and agent processes;
 * Electron's keychain and the database are the usual substitutes.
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

// The user's answer to the approval question; the real one is an Electron window.
const prompt = vi.hoisted(() => ({ show: (): Promise<null> => Promise.resolve(null) }));
vi.mock('@main/core/workspaces/trust-prompt-window', () => ({
  showTrustPromptWindow: () => prompt.show(),
}));

const { db } = await import('@main/db/client');
const { agentSessions, repos, workItems, workItemWorktrees } = await import(
  '@main/db/schema-work-items'
);
const { addLane, createLaneRepo, git, insertRepoAndItems, removeLaneRepo } = await import(
  '@main/core/lane-runs/_testing/lane-run-fixture'
);
const { turnOffArtifactTools } = await import('@main/core/acp/_testing/acp-test-chat');
const { getActiveSession, listActiveSessions } = await import(
  '@main/core/work-items/active-sessions'
);
const { startSession, stopSession } = await import('@main/core/work-items/session-service');
const { archiveWorktree } = await import('@main/core/worktrees/archive-worktree');
const { resolveAgentStartApproval } = await import('@main/core/worktrees/lane-agent-start');
const { LaneClosedError, whileRemovingLanes } = await import('@main/core/worktrees/lane-removal');
const { sendMessageToAgent } = await import('./send-to-agent');

const ITEM = 'item-a';
const LANE = 'lane-a2';
const CHAT = 'chat-1';

let repo: Awaited<ReturnType<typeof createLaneRepo>>;
let primary: string;
let lane: string;
let startsFile: string;

/** Where each agent process started so far. */
function agentStarts(): string[] {
  return readFileSync(startsFile, 'utf8').split('\n').filter(Boolean);
}

beforeAll(async () => {
  await turnOffArtifactTools();
});

beforeEach(async () => {
  db.delete(agentSessions).run();
  db.delete(workItemWorktrees).run();
  db.delete(workItems).run();
  db.delete(repos).run();
  repo = await createLaneRepo('chord-closed-lane-sends-');
  // Claude config that runs code: a Claude start in a lane asks about it.
  writeFileSync(
    path.join(repo.repoDir, '.mcp.json'),
    JSON.stringify({ mcpServers: { db: { command: 'node' } } })
  );
  await git(['add', '.mcp.json'], repo.repoDir);
  await git(['commit', '-m', 'mcp'], repo.repoDir);
  insertRepoAndItems(repo.repoDir, [ITEM]);
  db.update(workItems).set({ agentProvider: 'opencode', provisionStatus: 'ready' }).run();
  primary = await addLane({ repo, laneId: 'lane-a', workItemId: ITEM, dir: 'a' });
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

  startsFile = path.join(repo.root, 'starts.txt');
  appendFileSync(startsFile, '');
  const agent = writeAcpTestAgent(repo.root, 'agent', null);
  const script = path.join(repo.root, 'noting-agent.cjs');
  writeFileSync(
    script,
    [
      `require('node:fs').appendFileSync(${JSON.stringify(startsFile)}, process.cwd() + '\\n');`,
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

describe('a message for no chat in particular', () => {
  it("starts a chat in the primary when the newest chat's lane is archived", async () => {
    const targeted = { workItemId: ITEM, sessionId: CHAT, content: 'work here' };
    expect(await sendMessageToAgent(targeted)).toMatchObject({ success: true });
    expect((await archiveWorktree(LANE)).success).toBe(true);
    // Refused, and still not the chat the next message goes to.
    expect(await sendMessageToAgent(targeted)).toMatchObject({ success: false });
    const before = agentStarts();

    const sent = await sendMessageToAgent({ workItemId: ITEM, content: 'whoever listens' });

    expect(sent).toMatchObject({ success: true });
    expect(agentStarts()).toEqual([...before, primary]);
    expect(listActiveSessions().map((s) => s.sessionId)).not.toContain(CHAT);
  });

  it('resumes the newest chat whose lane is open, not a new one', async () => {
    db.insert(agentSessions)
      .values([
        {
          id: 'older-open',
          workItemId: ITEM,
          kind: 'chat',
          agentProviderId: 'opencode',
          externalSessionId: 'ext-open',
          // No lane of its own: it runs in the primary.
          worktreeId: null,
          status: 'suspended',
          lastActiveAt: 10,
        },
      ])
      .run();
    db.update(agentSessions)
      .set({ status: 'suspended', externalSessionId: 'ext-closed', lastActiveAt: 20 })
      .where(eq(agentSessions.id, CHAT))
      .run();
    expect((await archiveWorktree(LANE)).success).toBe(true);

    const sent = await sendMessageToAgent({ workItemId: ITEM, content: 'whoever listens' });

    expect(sent).toMatchObject({ success: true });
    expect(getActiveSession('older-open')).toBeDefined();
    expect(agentStarts()).toEqual([primary]);
  });
});

describe('a message for a chat in a closed lane whose setup never finished', () => {
  it.each(['failed', 'running'])(
    'is refused, not kept until a Restore runs setup again (setup %s)',
    async (setupStatus) => {
      db.update(workItemWorktrees).set({ setupStatus }).where(eq(workItemWorktrees.id, LANE)).run();
      const send = () =>
        sendMessageToAgent({ workItemId: ITEM, sessionId: CHAT, content: 'go on' });
      const refused = { success: false, error: { type: 'worktree_archived' } };

      await whileRemovingLanes([LANE], async () => {
        expect(await send()).toMatchObject(refused);
      });
      expect((await archiveWorktree(LANE)).success).toBe(true);
      expect(await send()).toMatchObject(refused);
    }
  );
});

describe('a launch under way when its lane closes', () => {
  /** Closes the lane for as long as `during` runs. */
  const whileClosed = (during: () => Promise<void>) => whileRemovingLanes([LANE], during);

  it('starts no agent there', async () => {
    const starting = startSession(CHAT, ITEM, {
      cwd: lane,
      providerId: 'opencode',
      kind: 'chat',
      initialPrompt: 'too late',
      taskEnvVars: {},
    });
    await whileClosed(async () => {
      await expect(starting).rejects.toBeInstanceOf(LaneClosedError);
    });
    expect(agentStarts()).toEqual([]);
  });

  it('is refused when the lane closed while the user was being asked', async () => {
    let starting: Promise<unknown> = Promise.resolve();
    let answer: (choice: 'run' | 'skip') => void = () => {};
    const asked = new Promise<void>((resolve) => {
      const ask: AskScriptApproval = () => {
        resolve();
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
    await asked;
    await whileClosed(async () => {
      answer('skip');
      await expect(starting).rejects.toBeInstanceOf(LaneClosedError);
    });
  });

  // Windows runs no shellSetup, so a terminal asks nothing there.
  it.runIf(process.platform !== 'win32')(
    'leaves its session stopped, not running, when it was waiting for that answer',
    async () => {
      writeFileSync(
        path.join(repo.repoDir, '.chord.json'),
        JSON.stringify({ shellSetup: 'source .envrc' })
      );
      await git(['add', '.chord.json'], repo.repoDir);
      await git(['commit', '-m', 'shell setup'], repo.repoDir);
      let close: () => void = () => {};
      const shown = new Promise<void>((resolve) => {
        prompt.show = () => {
          resolve();
          return new Promise((closed) => {
            close = () => closed(null);
          });
        };
      });
      const starting = startSession(CHAT, ITEM, {
        cwd: lane,
        providerId: 'opencode',
        kind: 'terminal',
        taskEnvVars: {},
      });
      await Promise.race([shown, starting]);

      await whileClosed(async () => {
        close();
        await expect(starting).rejects.toBeInstanceOf(LaneClosedError);
      });

      const [row] = db.select().from(agentSessions).where(eq(agentSessions.id, CHAT)).all();
      expect(row.status).toBe('suspended');
    }
  );
});
