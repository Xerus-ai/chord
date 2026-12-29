import { queryOptions, useMutation, useMutationState, useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import { agentSessionsChangedChannel } from '@shared/events/agentEvents';
import type { AgentSessionRow } from '@main/db/schema-work-items';
import { toast } from '@renderer/lib/hooks/use-toast';
import { events, rpc } from '@renderer/lib/ipc';
import { queryClient } from '@renderer/lib/query-client';
import { log } from '@renderer/utils/logger';

export const agentSessionsQueryKey = (workItemId: string) => ['agentSessions', workItemId] as const;

const CLOSE_SESSION_KEY = ['agentSessions', 'close'] as const;

/**
 * A work item's session rows, oldest first: the one read every surface shares.
 * Main announces each change (`wireAgentSessionsInvalidation`), so nothing
 * polls. The rows are local, so being offline does not pause the read.
 */
export function agentSessionsQueryOptions(workItemId: string) {
  return queryOptions({
    queryKey: agentSessionsQueryKey(workItemId),
    queryFn: async () => {
      const result = await rpc.agentSessions.getAll(workItemId);
      if (!result.success) throw new Error('the read was refused');
      return result.data.sessions;
    },
    networkMode: 'always',
  });
}

/** What every surface says when the rows could not be read. */
export function describeSessionsReadError(error: Error): string {
  return `Couldn't read this work item's sessions: ${error.message}`;
}

/**
 * Re-reads a work item's session rows the moment main says they changed. An
 * invalidation restarts a re-read but only joins a first read, which may have
 * passed the change already, so that one is followed by another.
 */
async function rereadAgentSessions(workItemId: string): Promise<void> {
  const queryKey = agentSessionsQueryKey(workItemId);
  const state = queryClient.getQueryState(queryKey);
  const joinsFirstRead = state?.fetchStatus === 'fetching' && state.data === undefined;
  await queryClient.invalidateQueries({ queryKey });
  if (joinsFirstRead) await queryClient.invalidateQueries({ queryKey });
}

export function wireAgentSessionsInvalidation(): void {
  events.on(agentSessionsChangedChannel, ({ workItemId }) => void rereadAgentSessions(workItemId));
}

/**
 * A work item's session rows. A session being closed already reads `done`:
 * ending its process can take seconds, and a read meanwhile still finds it
 * running. The row is not edited for it, so a close that fails leaves nothing
 * to undo — once it settles, the row reads as main has it.
 */
export function useAgentSessions(workItemId: string) {
  const closing = useMutationState({
    filters: { mutationKey: CLOSE_SESSION_KEY, status: 'pending' },
    select: (mutation) => mutation.state.variables as string,
  });
  const select = useCallback(
    (rows: AgentSessionRow[]) =>
      closing.length === 0
        ? rows
        : rows.map((row) => (closing.includes(row.id) ? { ...row, status: 'done' } : row)),
    [closing]
  );
  return useQuery({ ...agentSessionsQueryOptions(workItemId), select });
}

/** Ends a work item's session. A failure is said, and the session is back. */
export function useCloseAgentSession(workItemId: string) {
  return useMutation({
    mutationKey: CLOSE_SESSION_KEY,
    mutationFn: async (sessionId: string) => {
      const result = await rpc.agentSessions.markDone(sessionId);
      if (!result.success) throw new Error('The session was not marked done');
      return result.data.session;
    },
    networkMode: 'always',
    // The ended row takes over from "closing" with no read in between.
    onSuccess: (ended) => {
      queryClient.setQueryData(agentSessionsQueryKey(workItemId), (rows?: AgentSessionRow[]) =>
        rows?.map((row) => (row.id === ended?.id ? ended : row))
      );
    },
    onError: (error, sessionId) => {
      log.error('closeAgentSession: markDone failed', { sessionId, error });
      toast({
        title: 'Could not end the session',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
}
