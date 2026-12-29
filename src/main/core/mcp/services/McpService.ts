import os from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import type {
  AgentMcpMeta,
  McpLoadAllResponse,
  McpServer,
  RawServerEntry,
  ServerMap,
} from '@shared/mcp/types';
import { isReservedMcpServerName } from '@main/core/agent-artifact-tools/chord-server-name';
import { log } from '@main/lib/logger';
import { adaptForward, adaptReverse } from '../utils/adapters';
import { loadCatalog } from '../utils/catalog';
import { readServers, updateServers } from '../utils/config-io';
import { getAgentMcpMeta, getAllMcpAgentIds } from '../utils/config-paths';
import { mcpServerToRaw, rawEntryToMcpFields, rawToMcpServer } from '../utils/conversion';
import { createTransportPicker, type AgentServers } from '../utils/saved-transport';

export class McpService {
  constructor(private readonly homeDir: string) {}

  private _writeLock = Promise.resolve();

  /** Per agent, the servers last read for the form; dropped once a change reached every file. */
  private readonly loaded = new Map<string, ServerMap>();

  private async withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this._writeLock;
    let resolve: () => void;
    this._writeLock = new Promise<void>((r) => {
      resolve = r;
    });
    await prev;
    try {
      return await fn();
    } finally {
      resolve!();
    }
  }

  async loadAll(): Promise<McpLoadAllResponse> {
    return this.withWriteLock(async () => {
      const serversByName = new Map<string, { server: McpServer; providers: Set<string> }>();

      for (const { meta, servers: rawServers } of await this.readEachAgent()) {
        if (!rawServers) continue;
        const { agentId } = meta;
        this.loaded.set(agentId, rawServers);
        const canonical = adaptReverse(meta.adapter, rawServers);

        for (const [name, raw] of Object.entries(canonical)) {
          const existing = serversByName.get(name);
          if (existing) {
            existing.providers.add(agentId);

            const newServer = rawToMcpServer(name, raw, existing.providers);
            const existingKeyCount = Object.keys(rawEntryToMcpFields(existing.server)).length;
            const newKeyCount = Object.keys(rawEntryToMcpFields(newServer)).length;
            if (newKeyCount > existingKeyCount) {
              existing.server = newServer;
            }
          } else {
            const providers = new Set([agentId]);
            serversByName.set(name, {
              server: rawToMcpServer(name, raw, providers),
              providers,
            });
          }
        }
      }

      const installed: McpServer[] = [];
      for (const { server, providers } of serversByName.values()) {
        server.providers = Array.from(providers);
        installed.push(server);
      }

      const catalog = loadCatalog();

      return { installed, catalog };
    });
  }

  async saveServer(server: McpServer): Promise<void> {
    if (!server.name || !/^[\w\-._]+$/.test(server.name)) {
      throw new Error(`Invalid server name: "${server.name}"`);
    }
    // Chord injects its own server under this name into every agent session;
    // a user entry would collide with it in the agent's tool namespace.
    if (isReservedMcpServerName(server.name)) {
      throw new Error(
        `"${server.name}" is reserved for Chord's built-in artifact tools. Choose another name.`
      );
    }
    return this.withWriteLock(async () => {
      const selectedProviders = new Set(server.providers);
      const raw = mcpServerToRaw(server);
      const transportFor =
        server.transport === 'http' ? createTransportPicker(server, await this.formAgents()) : null;
      return this.updateEachAgent((meta, servers) => {
        if (!selectedProviders.has(meta.agentId)) return removeEntry(servers, server.name);
        const wanted = transportFor ? { ...raw, type: transportFor(meta, servers) } : raw;
        const adaptedEntry = adaptForward(meta.adapter, { [server.name]: wanted })[server.name];
        if (!adaptedEntry) {
          // Chord cannot write this server for the agent. That is fine only when the agent's own
          // entry already agrees with it; otherwise the save reports the agent.
          if (storedAgrees(meta, servers, server.name, raw)) return null;
          throw new Error(
            `Chord cannot write "${server.name}" as a ${server.transport} server there; ` +
              `edit ${meta.configPath} yourself`
          );
        }
        return { ...servers, [server.name]: adaptedEntry };
      });
    });
  }

  async removeServer(serverName: string): Promise<void> {
    return this.withWriteLock(() =>
      this.updateEachAgent((_meta, servers) => removeEntry(servers, serverName))
    );
  }

  /** Every agent with the servers the form was filled from. */
  private async formAgents(): Promise<AgentServers[]> {
    return (await this.readEachAgent()).map(({ meta, servers }) => ({
      meta,
      servers: this.loaded.get(meta.agentId) ?? servers,
      readable: servers !== null,
    }));
  }

  /** Every agent's servers; `null`, and a log line, for a config that cannot be read. */
  private async readEachAgent(): Promise<{ meta: AgentMcpMeta; servers: ServerMap | null }[]> {
    const agents: { meta: AgentMcpMeta; servers: ServerMap | null }[] = [];
    for (const agentId of getAllMcpAgentIds()) {
      const meta = getAgentMcpMeta(agentId, this.homeDir);
      if (!meta) continue;
      try {
        agents.push({ meta, servers: await readServers(meta) });
      } catch (err) {
        log.warn(`Failed to read MCP config for ${agentId}:`, err);
        agents.push({ meta, servers: null });
      }
    }
    return agents;
  }

  /**
   * Apply a change to every agent's config. An agent whose file cannot be read, parsed or
   * written is reported with the reason; the others are still updated. The rejection is an
   * AggregateError holding each agent's own error.
   */
  private async updateEachAgent(
    change: (meta: AgentMcpMeta, servers: ServerMap) => ServerMap | null
  ): Promise<void> {
    const errors: Error[] = [];
    const failures: string[] = [];
    for (const agentId of getAllMcpAgentIds()) {
      const meta = getAgentMcpMeta(agentId, this.homeDir);
      if (!meta) continue;
      try {
        await updateServers(meta, (servers) => change(meta, servers));
      } catch (err: unknown) {
        log.error(`Failed to update MCP config for ${agentId}:`, err);
        const error = err instanceof Error ? err : new Error(String(err));
        errors.push(error);
        failures.push(`${agentId}: ${error.message}`);
      }
    }
    if (errors.length) {
      throw new AggregateError(errors, `Failed to update MCP config for ${failures.join('; ')}`);
    }
    this.loaded.clear();
  }
}

/**
 * Whether everything the agent's entry of that name states matches the wanted server. A field it
 * does not state is no conflict: Codex keeps an HTTP server's auth in keys of its own.
 */
function storedAgrees(
  meta: AgentMcpMeta,
  servers: ServerMap,
  name: string,
  wanted: RawServerEntry
): boolean {
  if (!Object.hasOwn(servers, name)) return false;
  const canonical = adaptReverse(meta.adapter, { [name]: servers[name] })[name];
  const stored = mcpServerToRaw(rawToMcpServer(name, canonical, new Set()));
  return Object.entries(stored).every(([key, value]) => isDeepStrictEqual(value, wanted[key]));
}

function removeEntry(servers: ServerMap, name: string): ServerMap | null {
  if (!Object.hasOwn(servers, name)) return null;
  const next = { ...servers };
  delete next[name];
  return next;
}

export const mcpService = new McpService(os.homedir());
