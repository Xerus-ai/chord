import { z } from 'zod';
import { AGENT_PROVIDER_IDS } from '@shared/agent-provider-registry';
import type { DependencyCategory, DependencyId } from '@shared/dependencies';
import { createRPCController } from '@shared/ipc/rpc';
import { checkLocalAgentUpdates, updateLocalAgent } from './agent-update-service';
import { getDependencyManager } from './dependency-manager';

const dependencyId = z.enum(['git', 'gh', 'tmux', 'ssh', 'node', ...AGENT_PROVIDER_IDS]);
const category = z.enum(['core', 'agent']);
const connectionArg = z.string().optional();

export const dependenciesController = createRPCController(
  {
    getAll: async (connectionId?: string) => {
      const mgr = await getDependencyManager(connectionId);
      return Object.fromEntries(mgr.getAll());
    },
    get: async (id: DependencyId, connectionId?: string) => {
      const mgr = await getDependencyManager(connectionId);
      return mgr.get(id);
    },
    getByCategory: async (cat: DependencyCategory, connectionId?: string) => {
      const mgr = await getDependencyManager(connectionId);
      return mgr.getByCategory(cat);
    },
    probe: async (id: DependencyId, connectionId?: string) => {
      const mgr = await getDependencyManager(connectionId);
      return mgr.probe(id);
    },
    probeAll: async (connectionId?: string) => {
      const mgr = await getDependencyManager(connectionId);
      return mgr.probeAll();
    },
    probeCategory: async (cat: DependencyCategory, connectionId?: string) => {
      const mgr = await getDependencyManager(connectionId);
      return mgr.probeCategory(cat);
    },
    install: async (id: DependencyId, connectionId?: string) => {
      const mgr = await getDependencyManager(connectionId);
      return mgr.install(id);
    },
    /** Agents on this machine compared with their latest releases (devstation-ext). */
    checkAgentUpdates: () => checkLocalAgentUpdates(),
    /** Runs an agent's update command on this machine, outside any lane. */
    updateAgent: (id: string) => updateLocalAgent(id),
  },
  {
    getAll: z.tuple([connectionArg]),
    get: z.tuple([dependencyId, connectionArg]),
    getByCategory: z.tuple([category, connectionArg]),
    probe: z.tuple([dependencyId, connectionArg]),
    probeAll: z.tuple([connectionArg]),
    probeCategory: z.tuple([category, connectionArg]),
    install: z.tuple([dependencyId, connectionArg]),
    checkAgentUpdates: z.tuple([]),
    updateAgent: z.tuple([z.string()]),
  }
);
