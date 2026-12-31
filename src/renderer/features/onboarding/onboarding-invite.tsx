import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Mail } from 'lucide-react';
import { useCallback, useState } from 'react';
import { canInviteToWorkspace } from '@renderer/features/setup/setup-steps';
import { workspacePeopleKey } from '@renderer/features/setup/use-setup-steps';
import { useWorkspaceMembership } from '@renderer/features/setup/use-workspace-membership';
import { cloudTeamApi } from '@renderer/lib/cloud-team-api';
import { Button } from '@renderer/lib/ui/button';
import { Input } from '@renderer/lib/ui/input';
import {
  OnboardingSection,
  RetryAction,
  RowTile,
  SectionFooter,
  SectionRow,
  type OnboardingStepProps,
} from './onboarding-section';
import { SECTION_STATES } from './onboarding-state';

/**
 * Sends the same organisation invitation the Team settings tab sends
 * (`cloudTeamApi.inviteToOrg`), so an invite from onboarding shows up in the same
 * pending list. Optional: it never counts toward what is left.
 */
export function OnboardingInviteSection({ index, isNext, step }: OnboardingStepProps) {
  const queryClient = useQueryClient();
  const { orgId, membership, isRead } = useWorkspaceMembership();
  const isOwner = canInviteToWorkspace(membership);
  // The step asks nothing more of these accounts, but nobody was invited either.
  const notTheirs = orgId === null || (isRead && !isOwner);

  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string[]>([]);
  const [sendError, setSendError] = useState<string | null>(null);

  const error = sendError ?? (step.state === 'unknown' ? step.note : null);

  const handleInvite = useCallback(async () => {
    const trimmed = email.trim();
    if (!trimmed || !orgId) return;

    setSending(true);
    setSendError(null);
    try {
      await cloudTeamApi.inviteToOrg(orgId, trimmed);
      setSent((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
      setEmail('');
      void queryClient.invalidateQueries({ queryKey: workspacePeopleKey(orgId) });
    } catch (e) {
      setSendError(e instanceof Error ? e.message : 'Failed to send invite');
    } finally {
      setSending(false);
    }
  }, [email, orgId, queryClient]);

  return (
    <OnboardingSection
      index={index}
      isNext={isNext}
      title={step.title}
      meta={{ kind: 'label', label: 'Optional' }}
      description="Teammates see your work items as they run and can pick up where your agent left off."
      state={error ? 'error' : notTheirs ? 'todo' : SECTION_STATES[step.state]}
      answer={
        sent.length > 0 && (
          <>
            <span className="font-medium text-text-muted">{sent.length}</span> invited
          </>
        )
      }
      footer={
        error ? (
          <SectionFooter tone="error">
            {error}
            {!sendError && <RetryAction step={step} />}
          </SectionFooter>
        ) : orgId === null ? (
          <SectionFooter>
            Your account isn't part of a team yet, so there's nobody to invite.
          </SectionFooter>
        ) : notTheirs ? (
          <SectionFooter>Only the workspace owner can invite people.</SectionFooter>
        ) : undefined
      }
    >
      <SectionRow
        label="Invite by email"
        detail="They join your workspace."
        control={
          <div className="flex w-75 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Mail className="pointer-events-none absolute top-1/2 left-2.5 size-icon-xs -translate-y-1/2 text-text-passive" />
              <Input
                type="email"
                aria-label="Teammate email"
                placeholder="name@company.com"
                value={email}
                disabled={!isOwner || sending}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setSendError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleInvite();
                  }
                }}
                className="bg-surface-inset pl-7.5"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleInvite()}
              disabled={!isOwner || !email.trim() || sending}
            >
              {sending && <Loader2 className="animate-spin" />}
              Invite
            </Button>
          </div>
        }
      />
      {sent.map((address) => (
        <SectionRow
          key={address}
          className="min-h-11"
          leading={
            <RowTile className="size-6 rounded-full text-tiny font-semibold">
              {address.charAt(0).toUpperCase()}
            </RowTile>
          }
          label={<span className="font-normal">{address}</span>}
          control={<span className="text-tiny tracking-tiny text-text-passive">Invited</span>}
        />
      ))}
    </OnboardingSection>
  );
}
