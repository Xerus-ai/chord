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
import {
  keepUnmodelledFields,
  mcpServerToRaw,
  rawEntryToMcpFields,
  rawToMcpServer,
} from '../utils/conversion';

/** Some agents' configs could not be updated; `errors` holds each one's own error. */
export class McpUpdateError extends AggregateError {
  constructor(
    errors: Error[],
    message: string,
    /** The agents whose config was changed all the same. */
    readonly updated: string[]
  ) {
    super(errors, message);
    this.name = 'McpUpdateError';
  }
}

export class McpService {
  constructor(private readonly homeDir: string) {}

  private _writeLock = Promise.resolve();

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
      const agentIds = getAllMcpAgentIds();
      const serversByName = new Map<string, { server: McpServer; providers: Set<string> }>();

      for (const agentId of agentIds) {
        const meta = getAgentMcpMeta(agentId, this.homeDir);
        if (!meta) continue;

        let rawServers: ServerMap;
        try {
          rawServers = await readServers(meta);
        } catch (err) {
          log.warn(`Failed to read MCP config for ${agentId}:`, err);
          continue;
        }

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

  /**
   * Write the server to its providers and remove it from the `deselected` agents. Any other agent
   * keeps its own entry: `loadAll` leaves out an agent it could not read, so an agent missing from
   * the providers may still have the server.
   */
  async saveServer(server: McpServer, deselected: readonly string[] = []): Promise<void> {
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
    return this.withWriteLock(() => {
      const selectedProviders = new Set(server.providers);
      const raw = mcpServerToRaw(server);
      return this.updateEachAgent((meta, servers) => {
        if (!selectedProviders.has(meta.agentId)) {
          return deselected.includes(meta.agentId) ? removeEntry(servers, server.name) : null;
        }
        const adaptedEntry = adaptForward(meta.adapter, { [server.name]: raw })[server.name];
        if (!adaptedEntry) {
          // Chord cannot write this server for the agent. That is fine only when the agent's own
          // entry already agrees with it; otherwise the save reports the agent.
          if (storedAgrees(meta, servers, server.name, raw)) return null;
          throw new Error(
            `Chord cannot write "${server.name}" as a ${server.transport} server there; ` +
              `edit ${meta.configPath} yourself`
          );
        }
        const storedTransport = storedServer(meta, servers, server.name)?.transport;
        const entry = storedTransport
          ? keepUnmodelledFields(
              servers[server.name],
              adaptedEntry,
              storedTransport === server.transport
            )
          : adaptedEntry;
        return { ...servers, [server.name]: entry };
      });
    });
  }

  async removeServer(serverName: string): Promise<void> {
    return this.withWriteLock(() =>
      this.updateEachAgent((_meta, servers) => removeEntry(servers, serverName))
    );
  }

  /**
   * Apply a change to every agent's config. An agent whose file cannot be read, parsed or
   * written is reported with the reason; the others are still updated. The rejection is an
   * McpUpdateError, which names the agents that were.
   */
  private async updateEachAgent(
    change: (meta: AgentMcpMeta, servers: ServerMap) => ServerMap | null
  ): Promise<void> {
    const errors: Error[] = [];
    const failures: string[] = [];
    const updated: string[] = [];
    for (const agentId of getAllMcpAgentIds()) {
      const meta = getAgentMcpMeta(agentId, this.homeDir);
      if (!meta) continue;
      try {
        let changes = false;
        await updateServers(meta, (servers) => {
          const next = change(meta, servers);
          changes = next !== null;
          return next;
        });
        if (changes) updated.push(agentId);
      } catch (err: unknown) {
        log.error(`Failed to update MCP config for ${agentId}:`, err);
        const error = err instanceof Error ? err : new Error(String(err));
        errors.push(error);
        failures.push(`${agentId}: ${error.message}`);
      }
    }
    if (errors.length) {
      throw new McpUpdateError(
        errors,
        `Failed to update MCP config for ${failures.join('; ')}`,
        updated
      );
    }
  }
}

/** The agent's entry of that name as an `McpServer`; undefined when it has none. */
function storedServer(meta: AgentMcpMeta, servers: ServerMap, name: string): McpServer | undefined {
  if (!Object.hasOwn(servers, name)) return undefined;
  const canonical = adaptReverse(meta.adapter, { [name]: servers[name] })[name];
  return rawToMcpServer(name, canonical, new Set());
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
  const stored = storedServer(meta, servers, name);
  if (!stored) return false;
  return Object.entries(mcpServerToRaw(stored)).every(([key, value]) =>
    isDeepStrictEqual(value, wanted[key])
  );
}

function removeEntry(servers: ServerMap, name: string): ServerMap | null {
  if (!Object.hasOwn(servers, name)) return null;
  const next = { ...servers };
  delete next[name];
  return next;
}

export const mcpService = new McpService(os.homedir());
