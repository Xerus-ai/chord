import {
  DEFAULT_AGENT_ID,
  isValidProviderId,
  type AgentProviderId,
} from './agent-provider-registry';

/**
 * Agents Chord ran once and no longer does, by the id that sessions, work items and settings
 * stored then still hold. Nothing offers or starts them: the names are for showing those rows.
 */
const RETIRED_AGENT_NAMES = new Map([['gemini', 'Gemini']]);

export function getRetiredAgentName(providerId: string | null | undefined): string | null {
  return RETIRED_AGENT_NAMES.get(providerId ?? '') ?? null;
}

/** The refusal of whatever would start a retired agent, with the sentence to show. */
export function describeRetiredAgent(agentName: string) {
  return {
    type: 'agent_retired' as const,
    message: `${agentName} is no longer supported in Chord. Start a new session with another agent from the + menu.`,
  };
}

/** The agent new work starts with: the stored default, or Chord's own when it does not run that one. */
export function resolveDefaultAgent(stored: string | null | undefined): AgentProviderId {
  return isValidProviderId(stored) ? stored : DEFAULT_AGENT_ID;
}
