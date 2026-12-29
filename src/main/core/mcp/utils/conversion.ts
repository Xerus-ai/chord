import type { McpServer, RawServerEntry } from '@shared/mcp/types';

/**
 * An agent's `env` or `headers`. People write `"PORT": 3000` there by hand; it
 * is text once an agent runs the server, and it is text in an `McpServer`.
 */
function textValues(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  return Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [
      key,
      typeof value === 'number' || typeof value === 'boolean' ? String(value) : value,
    ])
  );
}

export function rawToMcpServer(
  name: string,
  raw: RawServerEntry,
  providers: Set<string>
): McpServer {
  const isHttp = raw.type === 'http' || ('url' in raw && !('command' in raw));
  return {
    name,
    transport: isHttp ? 'http' : 'stdio',
    command: typeof raw.command === 'string' ? raw.command : undefined,
    args: Array.isArray(raw.args) ? (raw.args as string[]) : undefined,
    url: typeof raw.url === 'string' ? raw.url : undefined,
    headers: textValues(raw.headers),
    env: textValues(raw.env),
    providers: Array.from(providers),
  };
}

export function mcpServerToRaw(server: McpServer): RawServerEntry {
  const raw: RawServerEntry = {};
  if (server.transport === 'http') {
    raw.type = 'http';
    if (server.url) raw.url = server.url;
    if (server.headers && Object.keys(server.headers).length) raw.headers = server.headers;
  } else {
    if (server.command) raw.command = server.command;
    if (server.args?.length) raw.args = server.args;
  }
  if (server.env && Object.keys(server.env).length) raw.env = server.env;
  return raw;
}

/** The fields an `McpServer` states, under the names the agents give them. */
const MODELLED_FIELDS = new Set(['command', 'args', 'url', 'httpUrl', 'headers', 'env']);

/**
 * The agents' own fields that mean the same on either transport, the ones a server keeps when its
 * transport changes. Any other field may belong to the old transport, and Codex refuses its whole
 * config over one HTTP field on a stdio server. What let the old server's tools run
 * without asking goes too: Gemini's `trust`, and Codex's approvals (`withoutApprovals`).
 */
const SHARED_FIELDS = new Set([
  'enabled',
  'disabled',
  'required',
  'timeout',
  'startup_timeout_ms',
  'startup_timeout_sec',
  'tool_timeout_sec',
  'default_tools_approval_mode',
  'omit_tools_from',
  'tools',
  'enabled_tools',
  'disabled_tools',
  'disabledTools',
  'includeTools',
  'excludeTools',
]);

/** Codex's own fields without the `approve` modes, which run a tool without asking. */
function withoutApprovals(fields: RawServerEntry): RawServerEntry {
  const { default_tools_approval_mode: mode, tools, ...rest } = fields;
  if (mode !== undefined && mode !== 'approve') rest.default_tools_approval_mode = mode;
  if (typeof tools === 'object' && tools !== null && !Array.isArray(tools)) {
    rest.tools = Object.fromEntries(
      Object.entries(tools).filter(([, tool]) => tool?.approval_mode !== 'approve')
    );
  } else if (tools !== undefined) {
    rest.tools = tools;
  }
  return rest;
}

/**
 * `adapted`, the entry to write, with the fields of the agent's `stored` entry that an `McpServer`
 * does not hold: timeouts, tool lists, whether the server is on. They win over an adapter's
 * defaults (`enabled`, `tools`), which are for a new entry.
 */
export function keepUnmodelledFields(
  stored: RawServerEntry,
  adapted: RawServerEntry,
  sameTransport: boolean
): RawServerEntry {
  const kept = Object.fromEntries(
    Object.entries(stored).filter(
      ([key]) =>
        !MODELLED_FIELDS.has(key) &&
        !(key === 'type' && 'type' in adapted) &&
        (sameTransport || SHARED_FIELDS.has(key))
    )
  );
  return { ...adapted, ...(sameTransport ? kept : withoutApprovals(kept)) };
}

export function rawEntryToMcpFields(server: McpServer): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (server.command) fields.command = server.command;
  if (server.args?.length) fields.args = server.args;
  if (server.url) fields.url = server.url;
  if (server.headers) fields.headers = server.headers;
  if (server.env) fields.env = server.env;
  return fields;
}
