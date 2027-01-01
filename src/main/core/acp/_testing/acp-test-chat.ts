import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { appSettingsService } from '@main/core/settings/settings-service';
import { startSession } from '@main/core/work-items/session-service';
import { db } from '@main/db/client';
import { agentSessions } from '@main/db/schema-work-items';
import { writeAcpTestAgent, type AcpTestAgent, type AcpTestAgentFailure } from './acp-test-agent';
import { laneEnvWithPathFirst, writeOpencodeShim } from './opencode-shim';

/** The artifact tools find their server through Electron's `app`, which a Node runner lacks. */
export async function turnOffArtifactTools(): Promise<void> {
  await appSettingsService.update('artifacts', {
    ...(await appSettingsService.get('artifacts')),
    enabled: false,
  });
}

export interface AcpTestChat {
  agent: AcpTestAgent;
  /** Launches the chat's agent, as the app does; again to restart a stopped one. */
  start: (initialPrompt?: string) => Promise<string>;
}

/**
 * Adds a chat on the test agent without starting it: a session row, and a lane
 * folder of its own under `root`. Uses whatever `@main/db/client` the suite
 * provides (a migrated test DB); the work item must exist, and the artifact
 * tools must be off (`turnOffArtifactTools`).
 */
export async function addAcpTestChat(
  root: string,
  chat: { sessionId: string; workItemId: string; failOn?: AcpTestAgentFailure }
): Promise<AcpTestChat> {
  const { sessionId, workItemId, failOn = null } = chat;
  const lane = join(root, sessionId);
  mkdirSync(lane);
  const agent = writeAcpTestAgent(root, `${sessionId}-agent`, failOn);
  const bin = writeOpencodeShim(join(root, `${sessionId}-bin`), agent.script);
  await db.insert(agentSessions).values({
    id: sessionId,
    workItemId,
    kind: 'chat',
    agentProviderId: 'opencode',
    status: 'active',
  });
  const start = (initialPrompt?: string) =>
    startSession(sessionId, workItemId, {
      cwd: lane,
      providerId: 'opencode',
      kind: 'chat',
      initialPrompt,
      taskEnvVars: laneEnvWithPathFirst(bin),
    });
  return { agent, start };
}

/** Adds a chat (`addAcpTestChat`) and starts it. */
export async function startAcpTestChat(
  root: string,
  chat: { sessionId: string; workItemId: string; initialPrompt?: string }
): Promise<AcpTestAgent> {
  const { agent, start } = await addAcpTestChat(root, chat);
  await start(chat.initialPrompt);
  return agent;
}
