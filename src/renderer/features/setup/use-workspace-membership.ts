import { useQuery } from '@tanstack/react-query';
import { cloudTeamApi } from '@renderer/lib/cloud-team-api';
import { useAccountSession } from '@renderer/lib/hooks/useAccount';

/** The signed-in account's own workspace, and its membership of it. */
export function useWorkspaceMembership() {
  const { data: session } = useAccountSession();
  const user = session?.user as { orgId?: string | null; email?: string } | undefined;
  // Undefined until the session is read; null for an account with no workspace.
  const orgId = session === undefined ? undefined : (user?.orgId ?? null);

  const query = useQuery({
    queryKey: ['organizations', 'memberships'],
    queryFn: () => cloudTeamApi.getOrgs(),
    enabled: !!orgId,
    staleTime: 30_000,
  });

  return {
    orgId,
    email: user?.email ?? null,
    membership: query.data?.find((m) => m.org_id === orgId) ?? null,
    isRead: query.data !== undefined,
    isError: query.isError,
    refetch: query.refetch,
  };
}
