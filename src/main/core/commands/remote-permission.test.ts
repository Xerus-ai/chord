import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CloudCommand } from '@chord/protocol';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACP_TEST_PERMISSION,
  ACP_TEST_PROMPTS,
  readAcpTestAgentLog,
  type AcpTestAgent,
} from '@main/core/acp/_testing/acp-test-agent';
import { removeDirSync } from '@main/lib/remove-dir-sync';

/**
 * A teammate's Allow/Deny, from the delivered command to what the agent on
 * the owner's machine is told. Real agent processes, each waiting on a real
 * permission request, and the real ledger of published requests.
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
const { publishedPermissionRequests } = await import('@main/db/schema-sync');
const { repos, workItems, workItemWorktrees } = await import('@main/db/schema-work-items');
const { startAcpTestChat, turnOffArtifactTools } = await import(
  '@main/core/acp/_testing/acp-test-chat'
);
const { stopSession } = await import('@main/core/work-items/session-service');
const { executePermissionResponse } = await import('./command-executors');

const OWNER = 'user-ada';
const TEAMMATE = 'user-grace';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-remote-permission-')));
const started: string[] = [];

beforeAll(async () => {
  await turnOffArtifactTools();
  await db.insert(repos).values({ id: 'r-1', alias: 'repo', path: root });
  for (const id of ['item-a', 'item-b']) {
    await db.insert(workItems).values({ id, repoId: 'r-1', repoPath: root, name: id });
    await db
      .insert(workItemWorktrees)
      .values({ id: `lane-${id}`, workItemId: id, path: root, isPrimary: 1 });
  }
});

afterEach(async () => {
  await Promise.all(started.splice(0).map((sessionId) => stopSession(sessionId)));
});

afterAll(() => {
  removeDirSync(root);
});

function publishedRequest(sessionId: string) {
  return db
    .select()
    .from(publishedPermissionRequests)
    .where(eq(publishedPermissionRequests.sessionId, sessionId))
    .get();
}

/** A chat whose agent waits for permission, and the id of its published request. */
async function startWaitingChat(sessionId: string, workItemId: string) {
  started.push(sessionId);
  const agent = await startAcpTestChat(root, {
    sessionId,
    workItemId,
    initialPrompt: ACP_TEST_PROMPTS.askPermission,
  });
  const requestId = await vi.waitFor(() => {
    const row = publishedRequest(sessionId);
    if (!row) throw new Error('not published yet');
    return row.requestId;
  });
  return { agent, requestId };
}

function permissionResponse(
  workItemId: string,
  requestId: string,
  optionKind: string,
  issuerId = TEAMMATE
): CloudCommand {
  return {
    id: `command-${requestId}`,
    work_item_id: workItemId,
    session_id: null,
    issuer_id: issuerId,
    kind: 'permission_response',
    payload: { request_id: requestId, option_id: optionKind },
    status: 'claimed',
    status_reason: null,
    claimed_by_device: 'device-ada',
    claimed_at: '2026-12-28T10:00:01Z',
    acked_at: null,
    expires_at: null,
    created_at: '2026-12-28T10:00:00Z',
    work_item_creator_id: OWNER,
    work_item_approval_policy: 'participants',
  };
}

function answers(agent: AcpTestAgent): unknown[] {
  return readAcpTestAgentLog(agent)
    .filter((message) => message.method === undefined)
    .map((message) => message.result);
}

const picked = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } });

describe('a delivered permission response', () => {
  it('answers only a request of the work item it was issued for', async () => {
    const own = await startWaitingChat('own-a', 'item-a');
    const other = await startWaitingChat('other-b', 'item-b');

    await expect(
      executePermissionResponse(permissionResponse('item-a', other.requestId, 'allow_once'))
    ).rejects.toThrow('request belongs to another work item');

    expect(publishedRequest('other-b')?.status).toBe('pending');
    expect(publishedRequest('own-a')?.status).toBe('pending');
    expect(answers(own.agent)).toEqual([]);
    expect(answers(other.agent)).toEqual([]);
  });

  it('reaches the session that asked, not a sibling on the same work item', async () => {
    const first = await startWaitingChat('sibling-1', 'item-a');
    const second = await startWaitingChat('sibling-2', 'item-a');

    await executePermissionResponse(permissionResponse('item-a', second.requestId, 'reject_once'));

    await vi.waitFor(() =>
      expect(answers(second.agent)).toEqual([picked(ACP_TEST_PERMISSION.reject)])
    );
    expect(publishedRequest('sibling-2')?.status).toBe('resolved');
    expect(answers(first.agent)).toEqual([]);
    expect(publishedRequest('sibling-1')?.status).toBe('pending');
  });

  it("allows once for a teammate's Allow always, and always for the owner's", async () => {
    const teammate = await startWaitingChat('teammate-always', 'item-a');
    await executePermissionResponse(
      permissionResponse('item-a', teammate.requestId, 'allow_always')
    );
    await vi.waitFor(() =>
      expect(answers(teammate.agent)).toEqual([picked(ACP_TEST_PERMISSION.allowOnce)])
    );

    const owner = await startWaitingChat('owner-always', 'item-a');
    await executePermissionResponse(
      permissionResponse('item-a', owner.requestId, 'allow_always', OWNER)
    );
    await vi.waitFor(() =>
      expect(answers(owner.agent)).toEqual([picked(ACP_TEST_PERMISSION.allowAlways)])
    );
  });
});
