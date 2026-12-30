import { addExistingRepositoryFromFolder } from '@renderer/features/settings/create-repository';
import {
  readStepState,
  SETUP_STEP_TITLES,
  type SetupStep,
  type SetupStepId,
} from '@renderer/features/setup/setup-steps';
import { useSetupSteps } from '@renderer/features/setup/use-setup-steps';
import { useWorkItems } from '@renderer/lib/hooks/use-work-items';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { useGithubContext } from '@renderer/lib/providers/github-context-provider';
import { SetupChecklist } from './setup-checklist';

/** The setup steps still open, each leading to the place that finishes it. */
export function DashboardSetup({ onStartSession }: { onStartSession: () => void }) {
  const { navigate } = useNavigate();
  const { handleGithubConnect } = useGithubContext();
  const { items, isRead, error, refetchWorkItems } = useWorkItems();
  const setupSteps = useSetupSteps();

  const sessionState = readStepState({
    done: isRead ? items.length > 0 : undefined,
    failed: error !== null,
  });
  const sessionStep: SetupStep = {
    id: 'session',
    title: SETUP_STEP_TITLES.session,
    state: sessionState,
    note: sessionState === 'unknown' ? "Couldn't load your work items." : undefined,
    retry: () => void refetchWorkItems(),
  };

  const actions: Record<SetupStepId, () => void> = {
    workspace: () => navigate('settings', { tab: 'team' }),
    agent: () => navigate('settings', { tab: 'clis-models', card: 'default-agent' }),
    github: () => void handleGithubConnect(),
    repository: () => void addExistingRepositoryFromFolder(),
    invite: () => navigate('settings', { tab: 'team' }),
    session: onStartSession,
  };

  return <SetupChecklist steps={[...setupSteps, sessionStep]} onAction={(id) => actions[id]()} />;
}
