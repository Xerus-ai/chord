import type { AgentMcpMeta, McpServer, ServerMap } from '@shared/mcp/types';
import { entryTransport } from './adapters';

export interface AgentServers {
  meta: AgentMcpMeta;
  /**
   * What the agent's file holds; what it last held when it cannot be read; or, for the retry of a
   * failed save, what it held before that save. `null` when it was never read.
   */
  servers: ServerMap | null;
  /** Whether the file can be read now. */
  readable: boolean;
}

/**
 * Picks SSE or HTTP for each agent a server with a URL is saved to. Chord's form shows both as
 * `http`, so a save must not change what the agents' files say:
 *
 * - an agent whose entry states a transport, or that works it out by itself, keeps it, unless the
 *   entry is for another URL and an agent already has the server at the saved one;
 * - any other agent gets SSE when every agent that states a transport (of those at the saved URL if
 *   there are any, else of all) states SSE. An agent that does not have the server yet and needs
 *   the answer waits until the files of those agents can be read.
 */
export function createTransportPicker(
  server: McpServer,
  agents: AgentServers[]
): (meta: AgentMcpMeta, servers: ServerMap) => 'http' | 'sse' {
  const holders = agents.flatMap(({ meta, servers, readable }) => {
    const held = heldTransport(meta, servers ?? {}, server.name);
    return held ? [{ ...held, readable, agentId: meta.agentId }] : [];
  });
  const sameUrl = holders.filter(({ url }) => url === server.url);
  const deciding = (sameUrl.length ? sameUrl : holders).filter(({ stated }) => stated);
  const shared =
    deciding.length && deciding.every(({ transport }) => transport === 'sse') ? 'sse' : 'http';
  const unreadable = deciding.filter(({ readable }) => !readable).map(({ agentId }) => agentId);

  return (meta, servers) => {
    const own = heldTransport(meta, servers, server.name);
    if (own && (own.stated || !needsType(meta)) && (own.url === server.url || !sameUrl.length)) {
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
