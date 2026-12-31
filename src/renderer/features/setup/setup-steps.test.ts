import { describe, expect, it } from 'vitest';
import type { DependencyState } from '@shared/dependencies';
import {
  isAgentReady,
  isTeamStarted,
  isWorkspaceNamed,
  listOpenSteps,
  readStepState,
  type SetupStep,
} from './setup-steps';

const probe = (id: 'claude' | 'codex', status: DependencyState['status']): DependencyState => ({
  id,
  category: 'agent',
  status,
  version: null,
  path: null,
  checkedAt: 0,
});

describe('readStepState', () => {
  it('is checking until something answers', () => {
    expect(readStepState({ done: undefined, failed: false })).toBe('checking');
  });

  it('is unknown, not open, when the check failed without an answer', () => {
    expect(readStepState({ done: undefined, failed: true })).toBe('unknown');
  });

  it('keeps the last answer when a later check fails', () => {
    // A network blip must not turn a connected account into a question.
    expect(readStepState({ done: true, failed: true })).toBe('done');
    expect(readStepState({ done: false, failed: true })).toBe('open');
  });
});

describe('isWorkspaceNamed', () => {
  const owner = (name: string) => ({ name, role: 'owner' });
  const named = (over: Partial<Parameters<typeof isWorkspaceNamed>[0]>) =>
    isWorkspaceNamed({
      membership: owner("Dana's workspace"),
      kept: false,
      email: 'dana@acme.dev',
      ...over,
    });

  it('asks an owner whose workspace still has the name sign-in gave it', () => {
    expect(named({})).toBe(false);
  });

  it('asks when sign-in named it after the email domain, whatever the case', () => {
    expect(named({ membership: owner('Acme.dev') })).toBe(false);
  });

  it('does not ask again once the owner chose to keep that name', () => {
    expect(named({ kept: true })).toBe(true);
  });

  it('is done for a workspace someone named, on any machine', () => {
    expect(named({ membership: owner('Acme Engineering') })).toBe(true);
    expect(named({ membership: owner("Dana's workspace for testing") })).toBe(true);
  });

  it('does not ask a member, who cannot rename it', () => {
    expect(named({ membership: { name: "Dana's workspace", role: 'member' } })).toBe(true);
  });

  it('asks an admin, who is offered the rename', () => {
    expect(named({ membership: { name: "Dana's workspace", role: 'admin' } })).toBe(false);
  });

  it('has nothing to name without a workspace', () => {
    expect(named({ membership: null })).toBe(true);
  });
});

describe('isAgentReady', () => {
  const none = new Set<string>();

  it('is true for an agent whose command was found', () => {
    expect(isAgentReady('claude', { claude: probe('claude', 'available') }, null)).toBe(true);
  });

  it('is true for an agent found only by its config folder', () => {
    expect(
      isAgentReady('claude', { claude: probe('claude', 'missing') }, new Set(['claude']))
    ).toBe(true);
  });

  it('is false for an agent neither check found, even with another one installed', () => {
    const local = { claude: probe('claude', 'missing'), codex: probe('codex', 'available') };
    expect(isAgentReady('claude', local, new Set(['codex']))).toBe(false);
  });

  it('has no answer while either check has yet to report this agent', () => {
    // Main streams its probes in after start-up: an absent entry is not "missing".
    expect(isAgentReady('claude', {}, none)).toBeUndefined();
    expect(isAgentReady('claude', null, none)).toBeUndefined();
    expect(isAgentReady('claude', { claude: probe('claude', 'missing') }, null)).toBeUndefined();
  });

  it('does not ask about an agent that cannot be detected', () => {
    // Roo Code lives in VS Code; no probe will ever answer for it.
    expect(isAgentReady('roo', {}, none)).toBe(true);
  });

  it('is false when no agent is chosen', () => {
    expect(isAgentReady(null, {}, none)).toBe(false);
  });

  it('leaves the step unknown, not open, when no agent was found and a check failed', () => {
    const state = (...checks: [Parameters<typeof isAgentReady>[1], Set<string> | null]) =>
      readStepState({ done: isAgentReady(null, ...checks), failed: true });
    expect(state({}, null)).toBe('unknown');
    expect(state(null, none)).toBe('unknown');
    expect(state({}, none)).toBe('open');
  });
});

describe('isTeamStarted', () => {
  it('is false for someone alone with no invite out', () => {
    expect(isTeamStarted({ memberCount: 1, inviteStatuses: [] })).toBe(false);
  });

  it('is true once a second person is in, however they came', () => {
    expect(isTeamStarted({ memberCount: 2, inviteStatuses: [] })).toBe(true);
  });

  it('counts an invite only while it is pending', () => {
    expect(isTeamStarted({ memberCount: 1, inviteStatuses: ['revoked', 'pending'] })).toBe(true);
    expect(isTeamStarted({ memberCount: 1, inviteStatuses: ['revoked', 'declined'] })).toBe(false);
  });
});

describe('listOpenSteps', () => {
  it('keeps the steps to act on or retry, in order, and drops the finished and the unread', () => {
    const step = (id: SetupStep['id'], state: SetupStep['state']): SetupStep => ({
      id,
      title: id,
      state,
      retry: () => {},
    });
    const open = listOpenSteps([
      step('workspace', 'done'),
      step('agent', 'checking'),
      step('github', 'unknown'),
      step('repository', 'open'),
    ]);
    expect(open.map((s) => s.id)).toEqual(['github', 'repository']);
  });
});
