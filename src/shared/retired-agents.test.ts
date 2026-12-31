import { describe, expect, it } from 'vitest';
import { resolveTurnAgentName } from './agent-display-name';
import { isValidProviderId } from './agent-provider-registry';
import { AGENT_PROVIDERS } from './agent-providers';
import { labelAgentSession } from './agent-session-label';
import { getRetiredAgentName, resolveDefaultAgent } from './retired-agents';
import { agentTargets, skillScanPaths } from './skills/agentTargets';

/**
 * Chord ran Gemini until 2026-12. Rows stored then still hold its id: nothing offers it any more,
 * and what those rows show still has its name.
 */
describe('a retired agent', () => {
  it('is in no list an agent is picked or given skills from', () => {
    expect(isValidProviderId('gemini')).toBe(false);
    expect(AGENT_PROVIDERS.map((agent) => agent.name)).not.toContain('Gemini');
    expect(agentTargets.map((target) => target.id)).not.toContain('gemini');
    expect(skillScanPaths.filter((dir) => dir.includes('.gemini'))).toEqual([]);
  });

  it('keeps its name on its old sessions and turns', () => {
    const old = { title: null, agentProviderId: 'gemini' };
    expect(labelAgentSession({ ...old, kind: 'chat' })).toBe('Gemini');
    expect(labelAgentSession({ ...old, kind: 'terminal' })).toBe('Gemini');
    expect(labelAgentSession({ ...old, kind: 'chat', title: 'Fix login' })).toBe('Fix login');
    expect(resolveTurnAgentName({ sessionProviderId: 'gemini', senderName: 'Chord Agent' })).toBe(
      'Gemini'
    );
  });

  it('is told from an agent Chord runs and from an id it never knew', () => {
    expect(getRetiredAgentName('gemini')).toBe('Gemini');
    expect(getRetiredAgentName('claude')).toBeNull();
    expect(getRetiredAgentName('toString')).toBeNull();
    expect(getRetiredAgentName(null)).toBeNull();
  });
});

describe('resolveDefaultAgent', () => {
  it('keeps a default Chord runs, and reads any other as Claude Code', () => {
    expect(resolveDefaultAgent('codex')).toBe('codex');
    expect(resolveDefaultAgent('gemini')).toBe('claude');
    expect(resolveDefaultAgent(undefined)).toBe('claude');
  });
});
