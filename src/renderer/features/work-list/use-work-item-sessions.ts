import { useCallback, useEffect, useMemo } from 'react';
import type { AgentSessionRow } from '@main/db/schema-work-items';
import {
  describeSessionsReadError,
  useAgentSessions,
  useCloseAgentSession,
} from '@renderer/lib/hooks/use-agent-sessions';
import { restoreSessionTabInLayout } from './center-layout';
import { closeCenterTab, updateCenterLayout, useCenterTabs } from './center-tabs-store';
import type { UnreadSessions } from './pane-host';
import { keepSessionsOnLiveLanes } from './sessions-on-live-lanes';
import { useWorkItemWorktrees } from './use-work-item-worktrees';

/** A stable empty list: it feeds memo deps in the view. */
const NO_SESSIONS: AgentSessionRow[] = [];

/**
 * The owner's session rows for one work item, and the centre tabs that follow
 * them: live ones gain a tab, a lone chat session opens on first visit, and an
 * ended chat keeps a tab it was reopened in (`syncSessionTabsInLayout`).
 */
export function useWorkItemSessions(workItemId: string) {
  const { data: rows, error, isSuccess, isFetching, refetch } = useAgentSessions(workItemId);
  const { mutateAsync: endSession } = useCloseAgentSession(workItemId);
  const { syncSessions } = useCenterTabs(workItemId);
  const sessions = rows ?? NO_SESSIONS;

  // Closing a live session's tab ends it; an ended chat's tab (reopened to
  // read, step 5) just closes, and the chat stays listed under `+`.
  // A close that failed gives the tab back (the sync re-adds only running
  // ones), behind whatever the user moved on to. A session whose row is not
  // read is not on screen, so there is nothing to close.
  const closeSession = useCallback(
    (sessionId: string) => {
      const session = sessions.find((s) => s.id === sessionId);
      if (!session) return;
      closeCenterTab(workItemId, { kind: 'session', sessionId });
      if (session.status === 'done') return;
      endSession(sessionId).catch(() =>
        updateCenterLayout(workItemId, (layout) => restoreSessionTabInLayout(layout, sessionId))
      );
    },
    [workItemId, sessions, endSession]
  );

  // The lanes the strip follows: a session on an archived lane loses its tab
  // (devstation-lf5i). `worktrees.list` returns live lanes only; until it has
  // loaded, nothing is synced, so no tab is dropped against an empty list.
  const liveWorktrees = useWorkItemWorktrees(workItemId);
  const liveWorktreeIds = useMemo(
    () => (liveWorktrees ? new Set(liveWorktrees.map((worktree) => worktree.id)) : null),
    [liveWorktrees]
  );

  // Rows being re-read, or whose re-read failed, can lack a session whose tab
  // was just opened, and syncing against them would drop that tab.
  const rowsAreCurrent = isSuccess && !isFetching;
  useEffect(() => {
    if (!rowsAreCurrent || !liveWorktreeIds) return;
    syncSessions(keepSessionsOnLiveLanes(sessions, liveWorktreeIds));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- syncSessions only closes over the stable store `apply` and workItemId; listing it would re-run on every tab transition
  }, [sessions, rowsAreCurrent, liveWorktreeIds]);

  /** Why a session may be missing from `sessions`; undefined once they are read. */
  const isLoading = rows === undefined;
  const unread = useMemo<UnreadSessions | undefined>(() => {
    if (error) {
      return { label: describeSessionsReadError(error), onRetry: () => void refetch() };
    }
    return isLoading ? { label: 'Loading conversations…' } : undefined;
  }, [error, isLoading, refetch]);

  return { sessions, unread, closeSession };
}
