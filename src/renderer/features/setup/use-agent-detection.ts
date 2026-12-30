import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { AgentProviderDefinition } from '@shared/agent-provider-registry';
import { AGENT_PROVIDERS, listDetectableProviders } from '@shared/agent-providers';
import type { DependencyStatusMap } from '@shared/dependencies';
import { rpc } from '@renderer/lib/ipc';
import { dependenciesStore } from '@renderer/lib/stores/app-state';
import { useResourceData } from '@renderer/lib/stores/use-resource';

export interface AgentDetection {
  /** The agents on this machine, the ones with a command first. */
  detected: AgentProviderDefinition[];
  /** The command probes; null until they are read. */
  dependencies: DependencyStatusMap | null;
  /** The agents whose config folder is here; null until they are read. */
  harnessIds: ReadonlySet<string> | null;
  failed: boolean;
  retry: () => Promise<unknown>;
}

/** The agents whose config folder is on this machine; Settings reads the same entry. */
export const detectedAgentsQuery = {
  queryKey: ['skills', 'detectedAgents'] as const,
  queryFn: async () => {
    const result = await rpc.skills.getDetectedAgents();
    if (result.success && result.data) return result.data;
    throw new Error(result.error ?? 'Failed to detect installed agent harnesses');
  },
  // A local read: one that failed fails again at once, and it needs no network.
  retry: false,
  networkMode: 'always' as const,
};

/** Which coding agents this machine has, by their command and by their config folder. */
export function useAgentDetection(): AgentDetection {
  const { data: dependencies, error: dependenciesError } = useResourceData(dependenciesStore.local);
  const {
    data: harnessAgents,
    errorUpdateCount: harnessFailures,
    refetch: refetchHarness,
  } = useQuery(detectedAgentsQuery);

  const harnessIds = useMemo(
    () =>
      harnessAgents && new Set<string>(harnessAgents.filter((a) => a.installed).map((a) => a.id)),
    [harnessAgents]
  );

  const detected = useMemo(() => {
    const byCommand = listDetectableProviders().filter(
      (p) => dependencies?.[p.id]?.status === 'available'
    );
    const byFolder = AGENT_PROVIDERS.filter((p) => harnessIds?.has(p.id) && !byCommand.includes(p));
    return [...byCommand, ...byFolder];
  }, [dependencies, harnessIds]);

  return {
    detected,
    dependencies,
    harnessIds: harnessIds ?? null,
    failed: harnessFailures > 0 || dependenciesError !== undefined,
    retry: () => Promise.all([refetchHarness(), dependenciesStore.refreshAgents()]),
  };
}
