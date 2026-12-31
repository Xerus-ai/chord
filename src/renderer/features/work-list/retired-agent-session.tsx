import { useCallback, useMemo } from 'react';
import { describeRetiredAgent } from '@shared/retired-agents';
import { StateCard } from '@renderer/lib/components/state-card';
import type { StripTab } from './center-tab';
import { ChatThreadView } from './chat-thread-view';
import { MentionRosterProvider } from './mention-roster';
import type { MessageRevealRequest } from './message-reveal-request';
import { RevealNotice } from './reveal-notice';
import { findSessionWorktree } from './session-tab-model';
import { TranscriptList } from './transcript-list';
import { buildReadOnlyTranscript } from './transcript-rows';
import { useAgentTurns } from './turn-stream-context';
import { useLocalTranscriptSource } from './use-local-transcript-source';
import { useParticipants } from './use-participants';
import { useSessionChatMessages } from './use-session-chat-messages';
import { useThreadReveal } from './use-thread-reveal';
import { useWorkItemWorktrees } from './use-work-item-worktrees';
import { useWorkItemSource } from './work-item-source';

interface RetiredSession {
  id: string;
  workItemId: string;
  kind: string;
  worktreeId: string | null;
}

/**
 * A session of an agent Chord no longer runs (`@shared/retired-agents`). A chat stays readable,
 * with a notice where its composer was; a terminal kept nothing to read, so it only says so.
 */
export function RetiredAgentSession({
  session,
  agentName,
}: {
  session: RetiredSession;
  agentName: string;
}) {
  if (session.kind === 'terminal') {
    return (
      <StateCard
        badge="Not supported"
        title={`${agentName} is no longer supported`}
        description={`This terminal's output was not kept. ${agentName} and its files on this computer are untouched. To go on here, start a new session with another agent from the + menu.`}
      />
    );
  }
  return <RetiredAgentChat session={session} agentName={agentName} />;
}

/** Stands where the composer was. Only the owner can start another session in the work item. */
export function RetiredAgentNotice({
  agentName,
  viewer,
}: {
  agentName: string;
  viewer: 'owner' | 'member';
}) {
  return (
    <p className="shrink-0 border-t border-border-subtle bg-surface px-5 py-4 text-body tracking-body text-text-muted">
      {viewer === 'owner'
        ? describeRetiredAgent(agentName).message
        : `${agentName} is no longer supported in Chord, so this chat takes no more messages.`}{' '}
      You can still read it.
    </p>
  );
}

function RetiredAgentChat({ session, agentName }: { session: RetiredSession; agentName: string }) {
  const { id: sessionId, workItemId } = session;
  const { layoutKey } = useWorkItemSource();
  const { entries, seeded, mergeCloudRows } = useSessionChatMessages(workItemId, sessionId);
  const { turns, seedError } = useAgentTurns(sessionId);
  const { participants } = useParticipants(workItemId);
  const worktrees = useWorkItemWorktrees(workItemId);
  const items = useMemo(() => buildReadOnlyTranscript(entries, turns), [entries, turns]);
  const workspaceRoot = findSessionWorktree(worktrees, session.worktreeId)?.path ?? null;
  const onOpenArtifact = useLocalTranscriptSource(workItemId, workspaceRoot);

  // A notification can still point at a message in here.
  const tab = useMemo<StripTab>(() => ({ kind: 'session', sessionId }), [sessionId]);
  const ensureLoaded = useCallback(
    (request: MessageRevealRequest) => {
      if (request.row) mergeCloudRows([request.row]);
      return Promise.resolve(true);
    },
    [mergeCloudRows]
  );
  const reveal = useThreadReveal({ layoutKey, tab, items, ready: seeded, ensureLoaded });

  return (
    <MentionRosterProvider participants={participants}>
      <ChatThreadView
        workItemId={workItemId}
        transcript={
          <TranscriptList
            items={items}
            workItemId={workItemId}
            workspaceRoot={workspaceRoot}
            followKey={`${items.length}`}
            onOpenArtifact={onOpenArtifact}
            // Reset and Fork continue the agent's own conversation, which nothing can now.
            checkpoints={null}
            emptyLabel={seeded ? undefined : 'Loading messages…'}
            header={reveal.notFound ? <RevealNotice onDismiss={reveal.dismissNotice} /> : null}
            reveal={reveal.reveal}
            onRevealed={reveal.onRevealed}
          />
        }
        dock={
          seedError && (
            <div
              role="alert"
              className="border-t border-border-subtle bg-surface px-5 py-2 text-tiny tracking-tiny text-status-err"
            >
              {seedError}
            </div>
          )
        }
        composer={<RetiredAgentNotice agentName={agentName} viewer="owner" />}
      />
    </MentionRosterProvider>
  );
}
