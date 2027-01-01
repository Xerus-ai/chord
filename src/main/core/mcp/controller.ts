import { AGENT_PROVIDERS } from '@shared/agent-providers';
import type { DependencyId } from '@shared/dependencies';
import { createRPCController } from '@shared/ipc/rpc';
import type { McpProvidersResponse } from '@shared/mcp/types';
import { localDependencyManager } from '@main/core/dependencies/dependency-manager';
import { log } from '@main/lib/logger';
import { mcpArgSchemas } from './controller-args';
import { createMcpServerHandlers } from './server-handlers';
import { mcpService } from './services/McpService';
import { agentSupportsHttp, getAllMcpAgentIds } from './utils/config-paths';

function mapProviders(agentIds: string[]): McpProvidersResponse[] {
  return agentIds.map((id) => {
    const provider = AGENT_PROVIDERS.find((p) => p.id === id);
    const dep = localDependencyManager.get(id as DependencyId);
    return {
      id,
      name: provider?.name ?? id,
      installed: dep?.status === 'available',
      supportsHttp: agentSupportsHttp(id),
    };
  });
}

const handlers = {
  ...createMcpServerHandlers(mcpService),

  getProviders: async () => {
    try {
      return { success: true, data: mapProviders(getAllMcpAgentIds()) };
    } catch (error) {
      log.error('Failed to get MCP providers:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  refreshProviders: async () => {
    try {
      await localDependencyManager.probeCategory('agent');
      return { success: true, data: mapProviders(getAllMcpAgentIds()) };
    } catch (error) {
      log.error('Failed to refresh MCP providers:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};

export const mcpController = createRPCController(handlers, mcpArgSchemas);
