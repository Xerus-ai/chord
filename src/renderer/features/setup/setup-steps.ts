import type { AgentProviderId } from '@shared/agent-provider-registry';
import { listDetectableProviders } from '@shared/agent-providers';
import type { DependencyStatusMap } from '@shared/dependencies';

/**
 * The setup steps, for onboarding and the dashboard alike: one title and one
 * rule for "done" per step. Neither screen keeps a done flag of its own, so a
 * step skipped in onboarding is still open on the dashboard and one finished on
 * either is finished on both.
 */
export const SETUP_STEP_TITLES = {
  workspace: 'Name your workspace',
  agent: 'Set up your default agent',
  github: 'Connect GitHub',
  repository: 'Add a repository',
  invite: 'Invite your team',
  /** Only the dashboard can finish this one, so onboarding does not list it. */
  session: 'Start your first work session',
} as const;

export type SetupStepId = keyof typeof SETUP_STEP_TITLES;

/**
 * 'checking' has no answer yet, and 'unknown' is a check that failed without
 * one: neither may be shown as a step the user still has to do.
 */
export type SetupStepState = 'done' | 'open' | 'checking' | 'unknown';

export interface SetupStep {
  id: SetupStepId;
  title: string;
  state: SetupStepState;
  /** Why the step is open, or what could not be checked. */
  note?: string;
  /** Runs the step's check again. */
  retry: () => void;
}

/** An answer outlives a later failed check: a network blip is not a lost connection. */
export function readStepState({
  done,
  failed,
}: {
  /** Undefined until the first answer. */
  done: boolean | undefined;
  failed: boolean;
}): SetupStepState {
  if (done !== undefined) return done ? 'done' : 'open';
  return failed ? 'unknown' : 'checking';
}

/**
 * The names the server gives a workspace nobody named: "<name>'s workspace", or
 * the signup email's domain, which is what WorkOS calls one it creates.
 */
export function isGeneratedWorkspaceName(name: string, email: string | null): boolean {
  const domain = email?.split('@')[1]?.toLowerCase();
  return name.endsWith("'s workspace") || name.toLowerCase() === domain;
}

export function canRenameWorkspace(role: string): boolean {
  return role === 'owner' || role === 'admin';
}

export function isWorkspaceNamed({
  membership,
  kept,
  email,
}: {
  membership: { name: string; role: string } | null;
  /** The user chose the name it has (`workspace-name-choice.ts`). */
  kept: boolean;
  email: string | null;
}): boolean {
  if (!membership || !canRenameWorkspace(membership.role)) return true;
  return kept || !isGeneratedWorkspaceName(membership.name, email);
}

/**
 * Whether the default agent can run on this machine: its command was found, or
 * its config folder was. Undefined while a check has yet to report this agent;
 * main streams its probes in after start-up.
 */
export function isAgentReady(
  agentId: AgentProviderId | null,
  dependencies: DependencyStatusMap | null,
  harnessIds: ReadonlySet<string> | null
): boolean | undefined {
  if (agentId === null) return false;
  if (dependencies?.[agentId]?.status === 'available' || harnessIds?.has(agentId)) return true;
  // Nothing on the machine shows whether an undetectable agent is there.
  if (!listDetectableProviders().some((provider) => provider.id === agentId)) return true;
  return dependencies?.[agentId] && harnessIds ? false : undefined;
}

export function isTeamStarted({
  memberCount,
  inviteStatuses,
}: {
  memberCount: number;
  inviteStatuses: string[];
}): boolean {
  return memberCount > 1 || inviteStatuses.includes('pending');
}

/** The steps to put in front of the user: to do, or to check again. */
export function listOpenSteps(steps: SetupStep[]): SetupStep[] {
  return steps.filter((step) => step.state === 'open' || step.state === 'unknown');
}
