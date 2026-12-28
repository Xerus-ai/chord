import * as fs from 'fs/promises';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import * as jsoncParser from 'jsonc-parser';
import * as toml from 'smol-toml';
import type { AgentMcpMeta, RawServerEntry, ServerMap } from '@shared/mcp/types';
import { log } from '@main/lib/logger';
import { readFileIfExists, replaceFileIfUnchanged } from '@main/lib/replace-file-atomic';

// An agent's config file holds far more than its MCP servers (~/.claude.json: the account,
// every project's state, allowed tools). A file Chord cannot parse is reported, never replaced.

const MAX_UPDATE_ATTEMPTS = 3;

type ConfigObject = Record<string, unknown>;

/** The new servers map, or null to leave the file untouched. */
export type ServersChange = (servers: ServerMap) => ServerMap | null;

/** The file does not hold a config Chord can edit; it is left as it is. */
export class McpConfigParseError extends Error {
  constructor(
    readonly configPath: string,
    detail: string
  ) {
    super(
      `Cannot read the MCP servers in ${configPath}: ${detail}. Chord will not overwrite it; ` +
        'fix the file or let the agent finish writing it, then try again.'
    );
    this.name = 'McpConfigParseError';
  }
}

export class McpConfigConflictError extends Error {
  constructor(
    readonly configPath: string,
    attempts: number
  ) {
    super(
      `${configPath} changed during each of ${attempts} attempts to update its MCP servers; ` +
        'try again once the agent has finished writing it.'
    );
    this.name = 'McpConfigConflictError';
  }
}

// ── Read ───────────────────────────────────────────────────────────────────

export async function readServers(meta: AgentMcpMeta): Promise<ServerMap> {
  return locateServers(meta, parseConfig(meta, await readFileIfExists(meta.configPath))).servers;
}

/** The parsed config; undefined when the file is absent or blank. Throws McpConfigParseError. */
function parseConfig(meta: AgentMcpMeta, raw: string | undefined): ConfigObject | undefined {
  if (raw === undefined || !raw.trim()) return undefined;
  const parsed = meta.isToml ? parseToml(meta, raw) : parseJson(meta, raw);
  if (!isConfigObject(parsed)) {
    throw new McpConfigParseError(meta.configPath, 'the top level is not an object');
  }
  return parsed;
}

// Parse errors name a position and never quote the file: it holds API keys and tokens, and the
// message goes to the log and the UI.

function parseToml(meta: AgentMcpMeta, raw: string): unknown {
  try {
    return toml.parse(raw);
  } catch (err: unknown) {
    if (!(err instanceof toml.TomlError)) throw err;
    throw new McpConfigParseError(
      meta.configPath,
      `invalid TOML at line ${err.line}, column ${err.column}`
    );
  }
}

/** Comments and trailing commas are accepted: several agents allow them in their .json config. */
function parseJson(meta: AgentMcpMeta, raw: string): unknown {
  const errors: jsoncParser.ParseError[] = [];
  const parsed: unknown = jsoncParser.parse(raw, errors, { allowTrailingComma: true });
  if (errors.length) {
    const { error, offset } = errors[0];
    const lines = raw.slice(0, offset).split('\n');
    throw new McpConfigParseError(
      meta.configPath,
      `invalid JSON at line ${lines.length}, column ${lines[lines.length - 1].length + 1} ` +
        `(${jsoncParser.printParseErrorCode(error)})`
    );
  }
  return parsed;
}

interface LocatedServers {
  /** The server entries, the part a change may edit. */
  servers: ServerMap;
  /** Entries under the servers key that are not server objects; written back as they are. */
  others: ConfigObject;
}

/**
 * The servers at `meta.serversPath`. A missing key means no servers; a key (or a parent of it)
 * that holds something other than an object is a config Chord does not understand, so it
 * throws rather than replace it.
 */
function locateServers(meta: AgentMcpMeta, config: ConfigObject | undefined): LocatedServers {
  let current: unknown = config;
  const walked: string[] = [];
  for (const key of meta.serversPath) {
    if (current === undefined) break;
    if (!isConfigObject(current)) throw notAnObject(meta, walked);
    walked.push(key);
    current = current[key];
  }
  if (current === undefined) return { servers: {}, others: {} };
  if (!isConfigObject(current)) throw notAnObject(meta, walked);

  const located: LocatedServers = { servers: {}, others: {} };
  for (const [name, entry] of Object.entries(current)) {
    if (isConfigObject(entry)) located.servers[name] = entry as RawServerEntry;
    else located.others[name] = entry;
  }
  return located;
}

function notAnObject(meta: AgentMcpMeta, keyPath: string[]): McpConfigParseError {
  return new McpConfigParseError(meta.configPath, `"${keyPath.join('.')}" is not an object`);
}

// ── Write ──────────────────────────────────────────────────────────────────

/**
 * Read the agent's config, apply `change` to its servers and write the result back atomically.
 * When another process (the agent's CLI) rewrites the file between the read and the rename,
 * the change is re-applied to the new content, so neither side's update is lost.
 */
export async function updateServers(meta: AgentMcpMeta, change: ServersChange): Promise<void> {
  for (let attempt = 1; attempt <= MAX_UPDATE_ATTEMPTS; attempt++) {
    const raw = await readFileIfExists(meta.configPath);
    const parsed = parseConfig(meta, raw);
    const located = locateServers(meta, parsed);
    const servers = change(located.servers);
    if (servers === null) return;
    // A blank existing file is most likely an agent's CLI mid-write (truncate, then write):
    // writing the template over it would lose everything the CLI is about to put back.
    if (raw !== undefined && parsed === undefined) {
      throw new McpConfigParseError(meta.configPath, 'the file is empty');
    }
    // Cloned, because the TOML parser's objects have no prototype and would never compare equal.
    if (isDeepStrictEqual(structuredClone(servers), structuredClone(located.servers))) return;

    const content = meta.isToml
      ? serializeToml(meta, parsed, { ...located.others, ...servers })
      : editJson(meta, raw, parsed, located, servers);
    await fs.mkdir(path.dirname(meta.configPath), { recursive: true });
    if (await replaceFileIfUnchanged(meta.configPath, raw, content)) return;
    log.info(`${meta.configPath} changed while updating its MCP servers; re-applying`);
  }
  throw new McpConfigConflictError(meta.configPath, MAX_UPDATE_ATTEMPTS);
}

/**
 * The config with its servers changed. A file laid out as JSON.stringify does it is written the
 * same way; any other is edited as text, entry by entry, so its comments and layout stay.
 */
function editJson(
  meta: AgentMcpMeta,
  raw: string | undefined,
  parsed: ConfigObject | undefined,
  { servers: current, others }: LocatedServers,
  servers: ServerMap
): string {
  const config = structuredClone(parsed ?? meta.template);
  const isPlain = raw === undefined || raw.trimEnd() === JSON.stringify(parsed, null, 2);
  setAtPath(config, meta.serversPath, { ...others, ...servers });
  if (isPlain) return JSON.stringify(config, null, 2) + (raw?.slice(raw.trimEnd().length) ?? '');

  const text = editJsonText(meta, raw, { servers: current, others }, servers);
  // Read back as a whole, so an edit that broke the file, touched another key or did not take
  // effect (duplicate keys) is never written.
  if (!isDeepStrictEqual(parseConfig(meta, text), config)) {
    throw new McpConfigParseError(meta.configPath, 'its servers cannot be edited in place');
  }
  return text;
}

/** No formattingOptions: jsonc-parser's formatter can alter text outside the edited entry. */
function editJsonText(
  meta: AgentMcpMeta,
  raw: string,
  { servers: current, others }: LocatedServers,
  servers: ServerMap
): string {
  let text = raw;
  const edit = (keyPath: string[], value: unknown): void => {
    text = jsoncParser.applyEdits(text, jsoncParser.modify(text, keyPath, value, {}));
  };
  const remaining = new Set([...Object.keys(others), ...Object.keys(current)]);
  for (const name of Object.keys(current)) {
    if (Object.hasOwn(servers, name)) continue;
    remaining.delete(name);
    // Removing the only entry leaves a trailing comma behind, so the emptied object is written.
    if (remaining.size === 0) edit(meta.serversPath, {});
    else edit([...meta.serversPath, name], undefined);
  }
  for (const [name, entry] of Object.entries(servers)) {
    if (!isDeepStrictEqual(entry, current[name])) edit([...meta.serversPath, name], entry);
  }
  return text;
}

function serializeToml(
  meta: AgentMcpMeta,
  parsed: ConfigObject | undefined,
  entries: ConfigObject
): string {
  const config = parsed ?? structuredClone(meta.template);
  setAtPath(config, meta.serversPath, entries);
  return toml.stringify(config as Parameters<typeof toml.stringify>[0]);
}

function setAtPath(obj: ConfigObject, pathSegments: string[], value: unknown): void {
  let current: ConfigObject = obj;
  for (let i = 0; i < pathSegments.length - 1; i++) {
    const key = pathSegments[i];
    if (typeof current[key] !== 'object' || current[key] === null) {
      current[key] = {};
    }
    current = current[key] as ConfigObject;
  }
  if (pathSegments.length > 0) {
    current[pathSegments[pathSegments.length - 1]] = value;
  }
}

function isConfigObject(value: unknown): value is ConfigObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
