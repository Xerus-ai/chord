import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import githubSvg from '@/assets/images/Github.svg?raw';
import jiraSvg from '@/assets/images/Jira.svg?raw';
import linearSvg from '@/assets/images/Linear.svg?raw';
import { useIntegrationsContext } from '@renderer/features/integrations/integrations-provider';
import { githubStatusQuery, useGithubStatus } from '@renderer/lib/hooks/use-github-status';
import { rpc } from '@renderer/lib/ipc';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { Button } from '@renderer/lib/ui/button';
import { SvgIcon } from './onboarding-cards';
import {
  FooterAction,
  OnboardingSection,
  RowStatus,
  RowTag,
  RowTile,
  SectionFooter,
  SectionRow,
  type OnboardingStepProps,
} from './onboarding-section';
import { SECTION_STATES } from './onboarding-state';

function ConnectControl({
  connected,
  loading,
  onConnect,
}: {
  connected: boolean;
  loading: boolean;
  onConnect: () => void;
}) {
  if (connected) return <RowStatus>Connected</RowStatus>;
  if (loading) return <Loader2 className="size-icon-md animate-spin text-text-passive" />;
  return (
    <Button variant="outline" size="xs" onClick={onConnect}>
      Connect
    </Button>
  );
}

const logoTile = (raw: string) => (
  <RowTile>
    <SvgIcon raw={raw} className="size-icon-sm" />
  </RowTile>
);

/**
 * The accounts step. It completes on GitHub — the one connection Chord needs
 * to open pull requests and follow their checks — while Linear and Jira are
 * labelled optional rather than silently not counting.
 */
export function OnboardingAccountsSection({ index, isNext, step }: OnboardingStepProps) {
  const queryClient = useQueryClient();
  // A linked GitHub account is machine state, not something this run did, so it
  // is read, never assumed. From the shared entry rather than `useGithubContext`:
  // onboarding mounts outside `AppContent`, where that provider lives.
  const { data: github } = useGithubStatus();
  const githubLogin = github?.user?.login ?? null;
  const githubConnected = step.state === 'done';
  const [githubConnecting, setGithubConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const githubError = connectError ?? (step.state === 'unknown' ? step.note : null);

  const { isLinearConnected, isLinearLoading, isJiraConnected, isJiraLoading } =
    useIntegrationsContext();
  const showIntegrationSetup = useShowModal('integrationSetupModal');

  // connectOAuth resolves with { success: false } instead of throwing, so the
  // result has to be inspected — marking the row "Connected" on a rejected
  // OAuth flow left the user believing GitHub was linked when it was not.
  const handleGithubConnect = useCallback(async () => {
    setConnectError(null);
    setGithubConnecting(true);
    try {
      const result = await rpc.github.connectOAuth();
      if (!result.success) {
        setConnectError(result.error ?? 'GitHub connection failed.');
        return;
      }
      await queryClient.fetchQuery(githubStatusQuery);
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : String(error));
    } finally {
      setGithubConnecting(false);
    }
  }, [queryClient]);

  return (
    <OnboardingSection
      index={index}
      isNext={isNext}
      title={step.title}
      meta={{ kind: 'estimate', label: '1 min' }}
      description="Chord opens pull requests and follows their checks through GitHub."
      state={githubError ? 'error' : SECTION_STATES[step.state]}
      answer={
        githubConnected && (
          <span className="font-medium text-text-muted">{githubLogin ?? 'Connected'}</span>
        )
      }
      footer={
        githubError && (
          <SectionFooter tone="error">
            {githubError}
            <FooterAction
              onClick={() => {
                setConnectError(null);
                step.retry();
              }}
            >
              Retry
            </FooterAction>
          </SectionFooter>
        )
      }
    >
      <SectionRow
        leading={logoTile(githubSvg)}
        label="GitHub"
        detail={
          githubConnected && githubLogin
            ? `Signed in as ${githubLogin}`
            : 'Pull requests, checks and reviews'
        }
        control={
          <ConnectControl
            connected={githubConnected}
            loading={githubConnecting}
            onConnect={() => void handleGithubConnect()}
          />
        }
      />
      <SectionRow
        leading={logoTile(linearSvg)}
        label={
          <>
            Linear
            <RowTag>Optional</RowTag>
          </>
        }
        detail="Link issues to work items"
        control={
          <ConnectControl
            connected={!!isLinearConnected}
            loading={isLinearLoading}
            onConnect={() => showIntegrationSetup({ integration: 'linear' })}
          />
        }
      />
      <SectionRow
        leading={logoTile(jiraSvg)}
        label={
          <>
            Jira
            <RowTag>Optional</RowTag>
          </>
        }
        detail="Link tickets to work items"
        control={
          <ConnectControl
            connected={!!isJiraConnected}
            loading={isJiraLoading}
            onConnect={() => showIntegrationSetup({ integration: 'jira' })}
          />
        }
      />
    </OnboardingSection>
  );
}
