import { useQuery } from '@tanstack/react-query';
import { cloudTeamApi } from '@renderer/lib/cloud-team-api';
import { useAccountSession } from '@renderer/lib/hooks/useAccount';

/** The signed-in account's own workspace, and its membership of it. */
export function useWorkspaceMembership() {
  const { data: session } = useAccountSession();
  const user = session?.user as { orgId?: string | null; email?: string } | undefined;
  // Undefined until the session is read; null for an account with no workspace.
  const orgId = session === undefined ? undefined : (user?.orgId ?? null);

  // The server refuses all of this until an expired session signs in again.
  const needsSignIn = session?.authState === 'reauth_required';

  const query = useQuery({
    queryKey: ['organizations', 'memberships'],
    queryFn: () => cloudTeamApi.getOrgs(),
    enabled: !!orgId && !needsSignIn,
    // A list without this workspace was read for the account signed in before.
    staleTime: ({ state }) => (state.data?.some((m) => m.org_id === orgId) ? 30_000 : 0),
  });
  const membership = query.data?.find((m) => m.org_id === orgId) ?? null;

  return {
    orgId,
    email: user?.email ?? null,
    membership,
    isRead: membership !== null || (query.isSuccess && !query.isFetching),
    hasFailed: query.errorUpdateCount > 0,
    needsSignIn,
    refetch: query.refetch,
  };
}
