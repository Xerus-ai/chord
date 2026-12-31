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

/** What a save of a server with a URL that failed for an agent it was meant for did elsewhere. */
interface UnfinishedSave {
  url: string | undefined;
  /** Per agent it reached: its servers from before that save, and the entry the save left there. */
  agents: Map<string, { before: ServerMap | null; left: RawServerEntry | undefined }>;
}

export class McpService {
  constructor(private readonly homeDir: string) {}

  private _writeLock = Promise.resolve();

  /** Per agent, the servers its file held when it could last be read. */
  private readonly lastRead = new Map<string, ServerMap>();

  /** By server name: a failed save changed some files, so only this tells its retry what they said. */
  private readonly unfinished = new Map<string, UnfinishedSave>();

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
      const agents = await this.agentsBeforeSave(server);
      const transportFor =
        server.transport === 'http' ? createTransportPicker(server, agents) : null;
      this.unfinished.delete(server.name);
      const change = (meta: AgentMcpMeta, servers: ServerMap): ServerMap | null => {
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
        const storedTransport = storedServer(meta, servers, server.name)?.transport;
        const entry = storedTransport
          ? keepUnmodelledFields(
              withoutOtherType(meta, servers[server.name], wanted.type),
              adaptedEntry,
              storedTransport === server.transport
            )
          : adaptedEntry;
        return { ...servers, [server.name]: entry };
      };
      const reached: UnfinishedSave['agents'] = new Map();
      return this.updateEachAgent(
        (meta, servers) => {
          const next = change(meta, servers);
          const before = agents.find((agent) => agent.meta.agentId === meta.agentId)?.servers;
          reached.set(meta.agentId, {
            before: before ?? null,
            left: entryOf(next ?? servers, server.name),
          });
          return next;
        },
        (failed) => {
          if (transportFor && failed.some((agentId) => selectedProviders.has(agentId))) {
            this.unfinished.set(server.name, { url: server.url, agents: reached });
          }
        }
      );
    });
  }

  async removeServer(serverName: string): Promise<void> {
    return this.withWriteLock(() => {
      this.unfinished.delete(serverName);
      return this.updateEachAgent((_meta, servers) => removeEntry(servers, serverName));
    });
  }

  /**
   * Every agent with its servers from before the save, or from before the failed one it retries.
   * An entry that is no longer what the failed save left there was changed since, and counts as is.
   */
  private async agentsBeforeSave({ name, url }: McpServer): Promise<AgentServers[]> {
    const unfinished = this.unfinished.get(name);
    const reached = unfinished?.url === url ? unfinished?.agents : undefined;
    return (await this.readEachAgent()).map(({ meta, servers }) => {
      const earlier = reached?.get(meta.agentId);
      const asLeft =
        earlier && (!servers || isDeepStrictEqual(entryOf(servers, name), earlier.left));
      return {
        meta,
        servers: (asLeft ? earlier.before : servers) ?? this.lastRead.get(meta.agentId) ?? null,
        readable: servers !== null,
      };
    });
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
   * AggregateError holding each agent's own error; `onFailure` gets those agents' ids first.
   */
  private async updateEachAgent(
    change: (meta: AgentMcpMeta, servers: ServerMap) => ServerMap | null,
    onFailure?: (agentIds: string[]) => void
  ): Promise<void> {
    const failures: { agentId: string; error: Error }[] = [];
    for (const agentId of getAllMcpAgentIds()) {
      const meta = getAgentMcpMeta(agentId, this.homeDir);
      if (!meta) continue;
      try {
        await updateServers(meta, (servers) => change(meta, servers));
      } catch (err: unknown) {
        log.error(`Failed to update MCP config for ${agentId}:`, err);
        const error = err instanceof Error ? err : new Error(String(err));
        failures.push({ agentId, error });
      }
    }
    if (failures.length) {
      onFailure?.(failures.map(({ agentId }) => agentId));
      const reasons = failures.map(({ agentId, error }) => `${agentId}: ${error.message}`);
      throw new AggregateError(
        failures.map(({ error }) => error),
        `Failed to update MCP config for ${reasons.join('; ')}`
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

/** The stored entry, without a `type` that names another transport than the one being written. */
function withoutOtherType(
  meta: AgentMcpMeta,
  stored: RawServerEntry,
  transport: unknown
): RawServerEntry {
  if (transport === undefined || entryTransport(meta.adapter, stored).transport === transport) {
    return stored;
  }
  const { type: _, ...rest } = stored;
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

function entryOf(servers: ServerMap, name: string): RawServerEntry | undefined {
  return Object.hasOwn(servers, name) ? servers[name] : undefined;
}

function removeEntry(servers: ServerMap, name: string): ServerMap | null {
  if (!Object.hasOwn(servers, name)) return null;
  const next = { ...servers };
  delete next[name];
  return next;
}

export const mcpService = new McpService(os.homedir());
