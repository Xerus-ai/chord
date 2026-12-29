import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import {
  ACP_TEST_AGENT_MODELS,
  isProcessRunning,
  readAcpTestAgentPids,
  writeAcpTestAgent,
} from './_testing/acp-test-agent';
import { laneEnvWithPathFirst, writeOpencodeShim } from './_testing/opencode-shim';
import { launchAcpSession } from './launch-acp-session';

/**
 * A launch that fails after the agent's session is open leaves nothing
 * running in the lane. The stored model and mode are applied once the session
 * is open; when the agent refuses that, the launch rejects and no session is
 * registered, so no teardown would ever stop the agent and what it started,
 * and on Windows the lane's folder could then not be removed.
 *
 * The real launch runs opencode's ACP bridge (`opencode acp`), found on the
 * PATH of the lane environment it is given; that PATH leads first to an
 * `opencode` that runs a small real ACP agent (`node`) which refuses
 * `session/set_config_option`. The database is the real migrated schema in
 * memory: the app's file needs Electron's `app` for its path.
 */
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-acp-launch-')));

afterAll(() => {
  removeDirSync(root);
});

describe('launchAcpSession', () => {
  it('stops the agent when applying the stored model fails', async () => {
    const sessionId = 'session-launch-refused';
    const lane = join(root, 'lane');
    mkdirSync(lane);
    const agent = writeAcpTestAgent(root, 'refuses-config', 'session/set_config_option');
    const bin = writeOpencodeShim(join(root, 'bin'), agent.script);

    await expect(
      launchAcpSession(sessionId, {
        workItemId: 'item-1',
        cwd: lane,
        providerId: 'opencode',
        resolveSelection: () => ({ model: ACP_TEST_AGENT_MODELS.other, effort: null, fast: false }),
        permissionMode: null,
        artifactTools: null,
        env: laneEnvWithPathFirst(bin),
        onExit: () => {},
      })
    ).rejects.toThrow('test agent refused session/set_config_option');

    const pids = readAcpTestAgentPids(agent);
    expect({
      agent: isProcessRunning(pids.agent),
      helper: isProcessRunning(pids.helper),
    }).toEqual({ agent: false, helper: false });
    rmSync(lane, { recursive: true });
    expect(existsSync(lane)).toBe(false);
  });
});
