import type { AgentMcpMeta, McpServer, ServerMap } from '@shared/mcp/types';
import { entryTransport } from './adapters';

/** An agent's servers, or `null` when its config cannot be read. */
export interface AgentServers {
  meta: AgentMcpMeta;
  servers: ServerMap | null;
}

/**
 * Picks SSE or HTTP for each agent a server with a URL is saved to. Chord's form shows both as
 * `http`, so a save must not change what the agents' files say:
 *
 * - an agent that has the server keeps its transport, unless its entry is for another URL and an
 *   agent states the transport of the saved one;
 * - an agent that does not have it yet gets SSE when every agent that states a transport (for the
 *   saved URL if any does, else for the URL it had) states SSE.
 */
export function savedTransport(
  server: McpServer,
  agents: AgentServers[]
): (meta: AgentMcpMeta, servers: ServerMap) => 'http' | 'sse' {
  const stated = agents.flatMap(({ meta, servers }) => {
    const held = heldTransport(meta, servers ?? {}, server.name);
    return held?.stated ? [held] : [];
  });
  const sameUrl = stated.filter(({ url }) => url === server.url);
  const known = sameUrl.length ? sameUrl : stated;
  const unread = agents
    .filter(({ meta, servers }) => !servers && server.providers.includes(meta.agentId))
    .map(({ meta }) => meta.agentId);

  return (meta, servers) => {
    const own = heldTransport(meta, servers, server.name);
    if (own && (own.url === server.url || !sameUrl.length)) return own.transport;
    if (!known.length && unread.length) {
      throw new Error(
        `Chord cannot tell whether "${server.name}" is an SSE or an HTTP server until it can ` +
          `read the config of ${unread.join(', ')}`
      );
    }
    return known.length && known.every(({ transport }) => transport === 'sse') ? 'sse' : 'http';
  };
}

/** What the agent's file holds for a server with a URL; `undefined` when it holds none. */
function heldTransport(meta: AgentMcpMeta, servers: ServerMap, name: string) {
  if (!Object.hasOwn(servers, name)) return undefined;
  const entry = servers[name];
  const url = entry.httpUrl ?? entry.url;
  return url === undefined ? undefined : { url, ...entryTransport(meta, entry) };
}
