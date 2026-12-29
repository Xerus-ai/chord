import { useCallback, useEffect, useMemo } from 'react';
import type { AgentSessionRow } from '@main/db/schema-work-items';
import { useAgentSessions, useCloseAgentSession } from '@renderer/lib/hooks/use-agent-sessions';
import { closeCenterTab, openCenterTab, useCenterTabs } from './center-tabs-store';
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
  const { data: rows, error, isSuccess, isFetching } = useAgentSessions(workItemId);
  const { mutateAsync: endSession } = useCloseAgentSession(workItemId);
  const { syncSessions } = useCenterTabs(workItemId);
  const sessions = rows ?? NO_SESSIONS;

  // Closing a live session's tab ends it; an ended chat's tab (reopened to
  // read, step 5) just closes, and the chat stays listed under `+`.
  // A close that failed gives the tab back: the sync re-adds only running ones.
  const closeSession = useCallback(
    (sessionId: string) => {
      const tab = { kind: 'session', sessionId } as const;
      closeCenterTab(workItemId, tab);
      if (sessions.find((s) => s.id === sessionId)?.status === 'done') return;
      endSession(sessionId).catch(() => openCenterTab(workItemId, tab));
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

  return { sessions, error, closeSession };
}
