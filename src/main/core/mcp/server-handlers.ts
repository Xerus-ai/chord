import type { McpServer } from '@shared/mcp/types';
import { log } from '@main/lib/logger';
import { McpUpdateError, type McpService } from './services/McpService';

/** The procedures that read and write the agents' configs, over the service they are given. */
export function createMcpServerHandlers(service: McpService) {
  return {
    loadAll: async () => {
      try {
        const data = await service.loadAll();
        return { success: true, data };
      } catch (error) {
        log.error('Failed to load MCP servers:', error);
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    /** A failed save names the agents it did change (`updated`). */
    saveServer: async (server: McpServer, deselected?: string[]) => {
      try {
        await service.saveServer(server, deselected);
        return { success: true };
      } catch (error) {
        log.error('Failed to save MCP server:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
          updated: error instanceof McpUpdateError ? error.updated : [],
        };
      }
    },

    removeServer: async (serverName: string) => {
      try {
        await service.removeServer(serverName);
        return { success: true };
      } catch (error) {
        log.error('Failed to remove MCP server:', error);
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
