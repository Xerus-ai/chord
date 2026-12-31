import type { AgentMcpMeta, McpServer, ServerMap } from '@shared/mcp/types';
import { entryTransport } from './adapters';

export interface AgentServers {
  meta: AgentMcpMeta;
  /** What the agent's file holds, or last held when it cannot be read; `null` if never read. */
  servers: ServerMap | null;
  /** Whether the file can be read now. */
  readable: boolean;
}

/**
 * What a retry has to know of the save that failed. That save changed some of the files already, so
 * they no longer tell that the URL was new, or, once the server moved off an agent, what it was.
 */
export interface FailedSave {
  url: string | undefined;
  /** No agent had the server at that URL: an entry at another URL is this server before the edit. */
  newUrl: boolean;
  /** What an agent without an entry of its own to go by was to get. */
  shared: 'http' | 'sse';
}

/**
 * Picks SSE or HTTP for each agent a server with a URL is saved to. Chord's form shows both as
 * `http`, so a save must not change what the agents' files say:
 *
 * - an agent whose entry states a transport, or that works it out by itself, keeps it, unless the
 *   entry is for another URL and an agent already had the server at the saved one;
 * - any other agent gets SSE when every agent that states a transport (for the saved URL if one
 *   does, else for the URL the server had) states SSE. An agent that does not have the server yet
 *   and needs the answer waits until the files of those agents can be read.
 *
 * `failed` is the last save of that name when it failed. It counts only for a retry: the same URL.
 */
export function createTransportPicker(
  server: McpServer,
  agents: AgentServers[],
  failed?: FailedSave
): {
  transportFor: (meta: AgentMcpMeta, servers: ServerMap) => 'http' | 'sse';
  /** What to pass as `failed` to the retry, should this save fail. */
  save: FailedSave;
} {
  const retried = failed?.url === server.url ? failed : undefined;
  const holders = agents.flatMap(({ meta, servers, readable }) => {
    const held = heldTransport(meta, servers ?? {}, server.name);
    return held ? [{ ...held, readable, agentId: meta.agentId }] : [];
  });
  const stated = holders.filter((holder) => holder.stated);
  const statedHere = stated.filter(({ url }) => url === server.url);
  const newUrl = retried?.newUrl ?? !holders.some(({ url }) => url === server.url);
  const deciding = statedHere.length || !newUrl ? statedHere : stated;
  const everySse = deciding.every(({ transport }) => transport === 'sse');
  const shared = deciding.length ? (everySse ? 'sse' : 'http') : (retried?.shared ?? 'http');
  const unreadable = deciding.filter(({ readable }) => !readable).map(({ agentId }) => agentId);

  const transportFor = (meta: AgentMcpMeta, servers: ServerMap) => {
    const own = heldTransport(meta, servers, server.name);
    if (own && (own.stated || !needsType(meta)) && (own.url === server.url || newUrl)) {
      return own.transport;
    }
    if (!own && unreadable.length && meta.adapter !== 'opencode') {
      throw new Error(
        `Chord cannot tell whether "${server.name}" is an SSE or an HTTP server until it can ` +
          `read the config of ${unreadable.join(', ')}`
      );
    }
    return shared;
  };
  return { transportFor, save: { url: server.url, newUrl, shared } };
}

/** Agents that expect a `type` beside a url. Qwen's keys state it; the others find it out. */
function needsType({ adapter }: AgentMcpMeta): boolean {
  return adapter === 'passthrough' || adapter === 'copilot';
}

/** The agent's entry for a server with a URL; `undefined` when it has none. */
function heldTransport(meta: AgentMcpMeta, servers: ServerMap, name: string) {
  if (!Object.hasOwn(servers, name)) return undefined;
  const entry = servers[name];
  const url = entry.httpUrl ?? entry.url;
  return url === undefined ? undefined : { url, ...entryTransport(meta.adapter, entry) };
}
