import { useQuery } from '@tanstack/react-query';
import { rpc } from '@renderer/lib/ipc';

export const GITHUB_STATUS_KEY = ['github:status'] as const;

/** Reads the status now; `useGithubStatus` keeps an answer for half a minute. */
export const githubStatusQuery = {
  queryKey: GITHUB_STATUS_KEY,
  queryFn: () => rpc.github.getStatus(),
};

/**
 * Whether this machine is linked to GitHub, as a single shared cache entry.
 * `GithubContextProvider` adds the connect flow on top of it; onboarding mounts
 * outside that provider and reads the same entry here.
 */
export function useGithubStatus() {
  return useQuery({ ...githubStatusQuery, staleTime: 30_000, refetchOnWindowFocus: true });
}
