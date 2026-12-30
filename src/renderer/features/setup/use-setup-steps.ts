import { useQuery } from '@tanstack/react-query';
import { isValidProviderId, type AgentProviderId } from '@shared/agent-provider-registry';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { cloudTeamApi } from '@renderer/lib/cloud-team-api';
import { useGithubStatus } from '@renderer/lib/hooks/use-github-status';
import { useRepos } from '@renderer/lib/hooks/use-repos';
import { agentConfig } from '@renderer/utils/agentConfig';
import {
  isAgentReady,
  isTeamStarted,
  isWorkspaceNamed,
  readStepState,
  SETUP_STEP_TITLES,
  type SetupStep,
} from './setup-steps';
import { useAgentDetection } from './use-agent-detection';
import { useWorkspaceMembership } from './use-workspace-membership';
import { useKeptWorkspaceNames } from './workspace-name-choice';

/** Who is in the workspace or asked to join it. Invalidate after sending an invite. */
export const workspacePeopleKey = (orgId: string) => ['organizations', orgId, 'people'] as const;

function useWorkspaceStep(): SetupStep {
  const { orgId, email, membership, isRead, isError, refetch } = useWorkspaceMembership();
  const kept = useKeptWorkspaceNames((state) => !!orgId && orgId in state.kept);
  const state = readStepState({
    done: orgId === null || (isRead ? isWorkspaceNamed({ membership, kept, email }) : undefined),
    failed: isError,
  });
  return {
    id: 'workspace',
    title: SETUP_STEP_TITLES.workspace,
    state,
    note: state === 'unknown' ? "Couldn't load your workspace." : undefined,
    retry: () => void refetch(),
  };
}

function useAgentStep(chosen: AgentProviderId | null | undefined): SetupStep {
  const { dependencies, harnessIds, failed, retry } = useAgentDetection();
  const { value: saved } = useAppSettingsKey('defaultAgent');
  const savedId = isValidProviderId(saved) ? saved : undefined;
  const agentId = chosen === undefined ? savedId : chosen;
  const state = readStepState({
    done: agentId === undefined ? undefined : isAgentReady(agentId, dependencies, harnessIds),
    failed,
  });
  const openNote = agentId
    ? `${agentConfig[agentId].name} isn't installed on this machine.`
    : undefined;
  return {
    id: 'agent',
    title: SETUP_STEP_TITLES.agent,
    state,
    note:
      state === 'unknown'
        ? "Couldn't check which agents are installed."
        : state === 'open'
          ? openNote
          : undefined,
    retry,
  };
}

function useGithubStep(): SetupStep {
  const { data, isError, refetch } = useGithubStatus();
  const state = readStepState({ done: data?.authenticated, failed: isError });
  return {
    id: 'github',
    title: SETUP_STEP_TITLES.github,
    state,
    note: state === 'unknown' ? "Couldn't check your GitHub connection." : undefined,
    retry: () => void refetch(),
  };
}

function useRepositoryStep(): SetupStep {
  // Archived repositories are left out: no work can start in one.
  const { repos, isRead, error, refetchRepos } = useRepos();
  const state = readStepState({
    done: isRead ? repos.length > 0 : undefined,
    failed: error !== null,
  });
  return {
    id: 'repository',
    title: SETUP_STEP_TITLES.repository,
    state,
    note: state === 'unknown' ? "Couldn't read the repositories added to Chord." : undefined,
    retry: () => void refetchRepos(),
  };
}

function useInviteStep(): SetupStep {
  const { orgId } = useWorkspaceMembership();
  const { data, isError, refetch } = useQuery({
    queryKey: workspacePeopleKey(orgId ?? ''),
    queryFn: async () => {
      const [members, invites] = await Promise.all([
        cloudTeamApi.getOrgMembers(orgId!),
        cloudTeamApi.getOrgInvites(orgId!),
      ]);
      return { memberCount: members.length, inviteStatuses: invites.map((i) => i.status) };
    },
    enabled: !!orgId,
  });
  const state = readStepState({
    done: orgId === null ? false : data && isTeamStarted(data),
    failed: isError,
  });
  return {
    id: 'invite',
    title: SETUP_STEP_TITLES.invite,
    state,
    note: state === 'unknown' ? "Couldn't check who is in your workspace." : undefined,
    retry: () => void refetch(),
  };
}

/**
 * The steps onboarding and the dashboard share, in order, each read from the
 * same cached facts. `chosenAgent` is the agent onboarding shows as picked,
 * before it is saved; without it the saved default is judged.
 */
export function useSetupSteps({
  chosenAgent,
}: { chosenAgent?: AgentProviderId | null } = {}): SetupStep[] {
  return [
    useWorkspaceStep(),
    useAgentStep(chosenAgent),
    useGithubStep(),
    useRepositoryStep(),
    useInviteStep(),
  ];
}
