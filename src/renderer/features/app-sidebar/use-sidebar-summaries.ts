import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo } from 'react';
import { agentSessionsChangedChannel } from '@shared/events/agentEvents';
import type { SidebarSummary } from '@shared/sidebar-summaries';
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key';
import { events, rpc } from '@renderer/lib/ipc';
import { useLiveWorktreeStatus } from './live-worktree-status-store';
import {
  invalidateSidebarSummariesFor,
  sidebarSummariesQueryOptions,
} from './sidebar-summaries-query';

export function useSidebarSummaries(workItemIds: string[]) {
  const stableKey = workItemIds.join(',');
  // The caller rebuilds its id array on every 5s poll. Deriving the ids from
  // the key keeps the identity stable, so the session listeners below are
  // registered once per real membership change instead of once per poll.
  const ids = useMemo(() => (stableKey === '' ? [] : stableKey.split(',')), [stableKey]);

  // Each lane's +/− is counted against Settings › Git › Compare base, so a
  // change to it is a different answer, read at once rather than at the next poll.
  const { value: gitSettings } = useAppSettingsKey('git');
  const compareBaseMode = gitSettings?.compareBase ?? null;

  const { data, isPending, error } = useQuery(
    sidebarSummariesQueryOptions({
      stableKey,
      compareBaseMode,
      fetchSummaries: async () => {
        const result = await rpc.workItems.getSidebarSummaries(ids);
        if (!result.success) throw new Error('workItems.getSidebarSummaries failed');
        return result.data.summaries as SidebarSummary[];
      },
    })
  );

  // A session started, ended or was created elsewhere (the tab, the rail, a
  // first prompt): its rows are read now, not at the next 10s poll.
  const queryClient = useQueryClient();
  const handleSessionsChanged = useCallback(
    ({ workItemId }: { workItemId: string }) => {
      void invalidateSidebarSummariesFor(queryClient, workItemId);
    },
    [queryClient]
  );

  useEffect(() => {
    if (ids.length === 0) return;

    const cleanups = ids.map((wid) =>
      events.on(agentSessionsChangedChannel, handleSessionsChanged, wid)
    );
    return () => cleanups.forEach((fn) => fn());
  }, [ids, handleSessionsChanged]);

  const summaryMap = useMemo(() => {
    const map = new Map<string, SidebarSummary>();
    if (data) {
      for (const s of data) map.set(s.id, s);
    }
    return map;
  }, [data]);

  const { runningWorkItemIds } = useLiveWorktreeStatus();

  return {
    summaryMap,
    runningIds: runningWorkItemIds,
    isPending,
    error,
  };
}
