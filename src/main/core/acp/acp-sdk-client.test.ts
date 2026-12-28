import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AcpPermissionRequest } from '@shared/acp-types';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import {
  ACP_TEST_AGENT_SESSION_ID,
  ACP_TEST_PERMISSION,
  ACP_TEST_PROMPTS,
  isProcessRunning,
  readAcpTestAgentLog,
  readAcpTestAgentPids,
  writeAcpTestAgent,
  type AcpTestAgent,
  type AcpTestAgentFailure,
} from './_testing/acp-test-agent';
import { AcpSDKClient } from './acp-sdk-client';

/**
 * An ACP session that fails to start leaves nothing running in its lane. The
 * agent is up before the handshake, so a refused `initialize` or `session/new`
 * left it, and what it started, in the lane: no session was registered, so no
 * teardown would ever stop it, and on Windows the lane's folder could then not
 * be removed. Real processes: `node` running a small ACP agent that refuses
 * one request and keeps running. The lane is removed without retries the
 * moment the start rejects.
 */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-acp-start-')));

afterAll(() => {
  removeDirSync(root);
});

describe('AcpSDKClient.start', () => {
  it.each<AcpTestAgentFailure>(['initialize', 'session/new'])(
    'stops the agent and what it started in the lane when %s is refused',
    async (failOn) => {
      const name = `refuses-${failOn!.replace('/', '-')}`;
      const lane = join(root, name);
      mkdirSync(lane);
      const agent = writeAcpTestAgent(root, name, failOn);
      const connection = new AcpSDKClient({
        command: process.execPath,
        args: [agent.script],
        cwd: lane,
        onSessionUpdate: () => {},
        onPermissionRequest: () => {},
        onPermissionWithdrawn: () => {},
        onError: (error) => {
          throw error;
        },
        onExit: () => {},
      });

      await expect(connection.start()).rejects.toThrow(`test agent refused ${failOn}`);

      const pids = readAcpTestAgentPids(agent);
      expect({
        agent: isProcessRunning(pids.agent),
        helper: isProcessRunning(pids.helper),
      }).toEqual({ agent: false, helper: false });
      rmSync(lane, { recursive: true });
      expect(existsSync(lane)).toBe(false);
    }
  );
});

/** The agent's permission requests go to the user, and only the user's answer goes back. */
describe('AcpSDKClient permission requests', () => {
  const connections: AcpSDKClient[] = [];
  afterEach(async () => {
    await Promise.all(connections.splice(0).map((connection) => connection.stop()));
  });

  async function openSession(name: string) {
    const lane = join(root, name);
    mkdirSync(lane);
    const agent = writeAcpTestAgent(root, name, null);
    const requests: AcpPermissionRequest[] = [];
    const withdrawn: string[] = [];
    const connection = new AcpSDKClient({
      command: process.execPath,
      args: [agent.script],
      cwd: lane,
      onSessionUpdate: () => {},
      onPermissionRequest: (request) => requests.push(request),
      onPermissionWithdrawn: (requestId) => withdrawn.push(requestId),
      onError: (error) => {
        throw error;
      },
      onExit: () => {},
    });
    connections.push(connection);
    await connection.start();
    return { agent, connection, requests, withdrawn };
  }

  function permissionReplies(agent: AcpTestAgent): unknown[] {
    return readAcpTestAgentLog(agent)
      .filter((message) => message.method === undefined)
      .map((message) => message.result);
  }

  it('waits for the answer and sends the agent the option that was picked', async () => {
    const { agent, connection, requests } = await openSession('asks-permission');
    let ended = false;
    const turn = connection.sendPrompt(ACP_TEST_PROMPTS.askPermission).then(() => {
      ended = true;
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));

    expect(requests[0]).toMatchObject({
      name: ACP_TEST_PERMISSION.title,
      kind: 'execute',
      input: { command: ACP_TEST_PERMISSION.command },
    });
    expect(requests[0].options.map((option) => option.optionId)).toEqual([
      ACP_TEST_PERMISSION.allowAlways,
      ACP_TEST_PERMISSION.allowOnce,
      ACP_TEST_PERMISSION.reject,
    ]);
    // A round trip through the agent: an answer sent on its own would be there by now.
    await connection.requestForSession('session/set_config_option', {});
    expect(permissionReplies(agent)).toEqual([]);
    expect(ended).toBe(false);

    const { requestId } = requests[0];
    expect(() => connection.respondToPermission('unknown', ACP_TEST_PERMISSION.reject)).toThrow(
      'unknown'
    );
    expect(() => connection.respondToPermission(requestId, 'not-offered')).toThrow('not-offered');
    connection.respondToPermission(requestId, ACP_TEST_PERMISSION.reject);
    await turn;

    expect(permissionReplies(agent)).toEqual([
      { outcome: { outcome: 'selected', optionId: ACP_TEST_PERMISSION.reject } },
    ]);
    expect(() => connection.respondToPermission(requestId, ACP_TEST_PERMISSION.allowOnce)).toThrow(
      requestId
    );
  });

  it('gives each request its own id', async () => {
    const { connection, requests } = await openSession('asks-twice');
    for (const count of [1, 2]) {
      const turn = connection.sendPrompt(ACP_TEST_PROMPTS.askPermission);
      await vi.waitFor(() => expect(requests).toHaveLength(count));
      connection.respondToPermission(requests[count - 1].requestId, ACP_TEST_PERMISSION.allowOnce);
      await turn;
    }
    expect(requests[0].requestId).not.toBe(requests[1].requestId);
  });

  it('reports a request the agent took back, which can no longer be answered', async () => {
    const { connection, requests, withdrawn } = await openSession('takes-back');
    void connection.sendPrompt(ACP_TEST_PROMPTS.withdrawPermission).catch(() => {});
    await vi.waitFor(() => expect(withdrawn).toHaveLength(1));
    expect(withdrawn).toEqual([requests[0].requestId]);
    expect(() =>
      connection.respondToPermission(requests[0].requestId, ACP_TEST_PERMISSION.allowOnce)
    ).toThrow(requests[0].requestId);
  });

  it('withdraws a waiting request when the session is stopped', async () => {
    const { connection, requests, withdrawn } = await openSession('stopped-waiting');
    connection.sendPrompt(ACP_TEST_PROMPTS.askPermission).catch(() => {});
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await connection.stop();
    expect(withdrawn).toEqual([requests[0].requestId]);
  });

  it('opens the session without choosing a permission mode for the user', async () => {
    const { agent } = await openSession('no-mode');
    const opened = readAcpTestAgentLog(agent).find((message) => message.method === 'session/new');
    expect(opened?.params).toMatchObject({ mcpServers: [] });
    expect(JSON.stringify(opened)).not.toContain('permissionMode');
  });

  it('cancels the running turn when asked, and says so when there is no session', async () => {
    const { agent, connection } = await openSession('cancelled-turn');
    let ended = false;
    const turn = connection.sendPrompt(ACP_TEST_PROMPTS.runUntilCancelled).then(() => {
      ended = true;
    });
    await connection.requestForSession('session/set_config_option', {});
    expect(ended).toBe(false);

    await connection.cancel();
    await turn;

    expect(
      readAcpTestAgentLog(agent).filter((message) => message.method === 'session/cancel')
    ).toMatchObject([{ params: { sessionId: ACP_TEST_AGENT_SESSION_ID } }]);

    const unstarted = new AcpSDKClient({
      command: process.execPath,
      args: [],
      cwd: root,
      onSessionUpdate: () => {},
      onPermissionRequest: () => {},
      onPermissionWithdrawn: () => {},
      onError: () => {},
      onExit: () => {},
    });
    await expect(unstarted.cancel()).rejects.toThrow('ACP session not started');
  });

  it('answers a waiting request as cancelled when the turn is cancelled', async () => {
    const { agent, connection, requests, withdrawn } = await openSession('cancelled-asking');
    const turn = connection.sendPrompt(ACP_TEST_PROMPTS.askPermission);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await connection.cancel();
    await turn;
    expect(permissionReplies(agent)).toEqual([{ outcome: { outcome: 'cancelled' } }]);
    expect(withdrawn).toEqual([requests[0].requestId]);
  });
});
