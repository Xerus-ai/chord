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
import { adaptForward, adaptReverse, entryTransport } from '../utils/adapters';
import { loadCatalog } from '../utils/catalog';
import { readServers, updateServers } from '../utils/config-io';
import { getAgentMcpMeta, getAllMcpAgentIds } from '../utils/config-paths';
import {
  keepUnmodelledFields,
  mcpServerToRaw,
  rawEntryToMcpFields,
  rawToMcpServer,
} from '../utils/conversion';
import { createTransportPicker, type AgentServers } from '../utils/saved-transport';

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

  /** Per agent, the servers its file held when it could last be read. */
  private readonly lastRead = new Map<string, ServerMap>();

  /**
   * Per server name, what a save that failed for an agent it was meant for started from. That save
   * changed the other files, so only this still tells its retry what the server was.
   */
  private readonly unfinished = new Map<string, AgentServers[]>();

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
    return this.withWriteLock(async () => {
      const selectedProviders = new Set(server.providers);
      const raw = mcpServerToRaw(server);
      const agents = await this.agentsBeforeSave(server.name);
      const transportFor =
        server.transport === 'http' ? createTransportPicker(server, agents) : null;
      this.unfinished.delete(server.name);
      const onFailure = (failed: string[]) => {
        if (failed.some((agentId) => selectedProviders.has(agentId))) {
          this.unfinished.set(server.name, agents);
        }
      };
      return this.updateEachAgent((meta, servers) => {
        if (!selectedProviders.has(meta.agentId)) {
          return deselected.includes(meta.agentId) ? removeEntry(servers, server.name) : null;
        }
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
        const storedTransport = storedServer(meta, servers, server.name)?.transport;
        const entry = storedTransport
          ? keepUnmodelledFields(
              storedForTransport(meta, servers[server.name], wanted.type),
              adaptedEntry,
              storedTransport === server.transport
            )
          : adaptedEntry;
        return { ...servers, [server.name]: entry };
      }, onFailure);
    });
  }

  async removeServer(serverName: string): Promise<void> {
    return this.withWriteLock(() => {
      this.unfinished.delete(serverName);
      return this.updateEachAgent((_meta, servers) => removeEntry(servers, serverName));
    });
  }

  /** Every agent with its servers from before the save of that name, or before the one it retries. */
  private async agentsBeforeSave(name: string): Promise<AgentServers[]> {
    const before = new Map(
      this.unfinished.get(name)?.map(({ meta, servers }) => [meta.agentId, servers])
    );
    return (await this.readEachAgent()).map(({ meta, servers }) => ({
      meta,
      servers: before.get(meta.agentId) ?? servers ?? this.lastRead.get(meta.agentId) ?? null,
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
        const servers = await readServers(meta);
        this.lastRead.set(agentId, servers);
        agents.push({ meta, servers });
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
   * McpUpdateError, which names the agents that were; `onFailure` gets the failed agents' ids first.
   */
  private async updateEachAgent(
    change: (meta: AgentMcpMeta, servers: ServerMap) => ServerMap | null,
    onFailure?: (agentIds: string[]) => void
  ): Promise<void> {
    const failed: string[] = [];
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
        failed.push(agentId);
        errors.push(error);
        failures.push(`${agentId}: ${error.message}`);
      }
    }
    if (errors.length) {
      onFailure?.(failed);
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

/** The stored entry, without a `type` that states another transport than the one being written. */
function storedForTransport(
  meta: AgentMcpMeta,
  stored: RawServerEntry,
  wanted: unknown
): RawServerEntry {
  if (wanted === undefined || entryTransport(meta, stored).transport === wanted) return stored;
  const { type: _type, ...rest } = stored;
  return rest;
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
