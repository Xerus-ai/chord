import type { AgentProviderId } from '@shared/agent-provider-registry';
import { resolveDefaultAgent } from '@shared/retired-agents';
import { appSettingsService, type SettingsStore } from './settings-service';

/** The agent a new work item is created with when its caller names none. */
export async function readDefaultAgent(
  settings: SettingsStore = appSettingsService
): Promise<AgentProviderId> {
  return resolveDefaultAgent(await settings.get('defaultAgent'));
}
