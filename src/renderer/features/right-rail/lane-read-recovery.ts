import type { QueryClient } from '@tanstack/react-query';

/**
 * Asks again for every read of a lane that failed: the Files list and a commit
 * tab read once and do not poll, so they would keep an error that is over.
 * One between two of its own retries needs nothing: the next one goes through.
 */
export async function refetchFailedLaneReads(client: QueryClient, laneId: string): Promise<void> {
  await client.invalidateQueries({
    predicate: ({ queryKey, state }) => queryKey.includes(laneId) && state.status === 'error',
  });
}
