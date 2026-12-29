import type { AgentMcpMeta, McpServer, ServerMap } from '@shared/mcp/types';
import { entryTransport } from './adapters';

export interface AgentServers {
  meta: AgentMcpMeta;
  /**
   * What the agent's file held when the form was filled: by the time of a save, or of its retry,
   * the file may be broken or already changed by the save itself. `null` when it was not read.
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
 *   entry is for another URL and an agent states the transport of the saved one;
 * - any other agent gets SSE when every agent that states a transport (for the saved URL if one
 *   does, else for the URL the server had) states SSE. An agent that does not have the server yet
 *   waits until the files of those agents can be read.
 */
export function createTransportPicker(
  server: McpServer,
  agents: AgentServers[]
): (meta: AgentMcpMeta, servers: ServerMap) => 'http' | 'sse' {
  const stated = agents.flatMap(({ meta, servers, readable }) => {
    const held = heldTransport(meta, servers ?? {}, server.name);
    return held?.stated ? [{ ...held, readable, agentId: meta.agentId }] : [];
  });
  const sameUrl = stated.filter(({ url }) => url === server.url);
  const deciding = sameUrl.length ? sameUrl : stated;
  const shared =
    deciding.length && deciding.every(({ transport }) => transport === 'sse') ? 'sse' : 'http';
  const unreadable = stated.filter(({ readable }) => !readable).map(({ agentId }) => agentId);

  return (meta, servers) => {
    const own = heldTransport(meta, servers, server.name);
    if (own && (own.stated || !needsType(meta)) && (own.url === server.url || !sameUrl.length)) {
      return own.transport;
    }
    if (!own && unreadable.length) {
      throw new Error(
        `Chord cannot tell whether "${server.name}" is an SSE or an HTTP server until it can ` +
          `read the config of ${unreadable.join(', ')}`
      );
    }
    return shared;
  };
}

/** Agents that expect a `type` beside a url; the others work the transport out by themselves. */
function needsType({ adapter }: AgentMcpMeta): boolean {
  return adapter === 'passthrough' || adapter === 'copilot';
}

/** The agent's entry for a server with a URL; `undefined` when it has none. */
function heldTransport(meta: AgentMcpMeta, servers: ServerMap, name: string) {
  if (!Object.hasOwn(servers, name)) return undefined;
  const entry = servers[name];
  const url = entry.httpUrl ?? entry.url;
  return url === undefined ? undefined : { url, ...entryTransport(meta, entry) };
}
