import type { QueryClient } from '@tanstack/react-query';
import { laneRegisteredChannel } from '@shared/events/workItemEvents';
import { events } from '@renderer/lib/ipc';
import { queryClient } from '@renderer/lib/query-client';

/**
 * Asks again for every read of a lane that failed: the Files list and a commit
 * tab read once and do not poll, so they would keep an error that is over.
 * Reads that name the lane carry its id in their key.
 */
export async function refetchFailedLaneReads(client: QueryClient, laneId: string): Promise<void> {
  await client.invalidateQueries({
    predicate: ({ queryKey, state }) =>
      queryKey.includes(laneId) && (state.status === 'error' || state.fetchFailureCount > 0),
  });
}

/** Main says when it can serve a lane; until then its reads fail. */
export function wireLaneReadRecovery(): void {
  events.on(laneRegisteredChannel, ({ worktreeId }) => {
    void refetchFailedLaneReads(queryClient, worktreeId);
  });
}
