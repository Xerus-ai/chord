import { useMemo } from 'react';
import { StateCard } from '@renderer/lib/components/state-card';
import { ChatThreadView } from './chat-thread-view';
import { findSessionWorktree } from './session-tab-model';
import { TranscriptList } from './transcript-list';
import { buildReadOnlyTranscript } from './transcript-rows';
import { useAgentTurns } from './turn-stream-context';
import { useLocalTranscriptSource } from './use-local-transcript-source';
import { useSessionChatMessages } from './use-session-chat-messages';
import { useWorkItemWorktrees } from './use-work-item-worktrees';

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
        description={`This terminal ran ${agentName}, which Chord no longer starts. ${agentName} and its files on this computer are untouched. To go on here, start a new session with another agent from the + menu.`}
      />
    );
  }
  return <RetiredAgentChat session={session} agentName={agentName} />;
}

function RetiredAgentChat({ session, agentName }: { session: RetiredSession; agentName: string }) {
  const { workItemId } = session;
  const { entries } = useSessionChatMessages(workItemId, session.id);
  const { turns, seedError } = useAgentTurns(session.id);
  const worktrees = useWorkItemWorktrees(workItemId);
  const items = useMemo(() => buildReadOnlyTranscript(entries, turns), [entries, turns]);
  const workspaceRoot = findSessionWorktree(worktrees, session.worktreeId)?.path ?? null;
  const { onOpenArtifact } = useLocalTranscriptSource(workItemId, workspaceRoot);

  return (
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
      composer={
        <p className="shrink-0 border-t border-border-subtle bg-surface px-5 py-4 text-body tracking-body text-text-muted">
          {agentName} is no longer supported in Chord. You can still read this chat. To go on, start
          a new session with another agent from the + menu.
        </p>
      }
    />
  );
}
