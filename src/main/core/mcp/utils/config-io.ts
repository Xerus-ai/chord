import * as fs from 'fs/promises';
import path from 'path';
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

export class McpConfigParseError extends Error {
  constructor(
    readonly configPath: string,
    format: string,
    detail: string
  ) {
    super(
      `${configPath} is not valid ${format} (${detail}). Chord will not overwrite it; ` +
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

  let parsed: unknown;
  const format = formatOf(meta);
  if (meta.isToml) {
    try {
      parsed = toml.parse(raw);
    } catch (err: unknown) {
      throw new McpConfigParseError(meta.configPath, format, errorMessage(err));
    }
  } else if (isJsonc(meta)) {
    const errors: jsoncParser.ParseError[] = [];
    parsed = jsoncParser.parse(raw, errors, { allowTrailingComma: true });
    if (errors.length) {
      const detail = errors
        .map((e) => `${jsoncParser.printParseErrorCode(e.error)} at offset ${e.offset}`)
        .join(', ');
      throw new McpConfigParseError(meta.configPath, format, detail);
    }
  } else {
    try {
      parsed = JSON.parse(raw);
    } catch (err: unknown) {
      throw new McpConfigParseError(meta.configPath, format, errorMessage(err));
    }
  }

  if (!isConfigObject(parsed)) {
    throw new McpConfigParseError(meta.configPath, format, 'the top level is not an object');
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
  return new McpConfigParseError(
    meta.configPath,
    formatOf(meta),
    `"${keyPath.join('.')}" is not an object`
  );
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
    // A blank existing file is most likely an agent's CLI mid-write (truncate, then write):
    // writing the template over it would lose everything the CLI is about to put back.
    if (raw !== undefined && !raw.trim()) {
      throw new McpConfigParseError(meta.configPath, formatOf(meta), 'the file is empty');
    }
    const parsed = parseConfig(meta, raw);
    const { servers: current, others } = locateServers(meta, parsed);
    const servers = change(current);
    if (servers === null) return;

    const content = serializeConfig(meta, raw, parsed, { ...others, ...servers });
    await fs.mkdir(path.dirname(meta.configPath), { recursive: true });
    if (await replaceFileIfUnchanged(meta.configPath, raw, content)) return;
    log.info(`${meta.configPath} changed while updating its MCP servers; re-applying`);
  }
  throw new McpConfigConflictError(meta.configPath, MAX_UPDATE_ATTEMPTS);
}

function serializeConfig(
  meta: AgentMcpMeta,
  raw: string | undefined,
  parsed: ConfigObject | undefined,
  entries: ConfigObject
): string {
  // JSONC is edited in place so its comments and formatting survive.
  if (isJsonc(meta) && raw !== undefined && parsed) {
    return jsoncParser.applyEdits(raw, jsoncParser.modify(raw, meta.serversPath, entries, {}));
  }
  const config = parsed ?? (structuredClone(meta.template) as ConfigObject);
  setAtPath(config, meta.serversPath, entries);
  if (meta.isToml) {
    return toml.stringify(config as Parameters<typeof toml.stringify>[0]);
  }
  return JSON.stringify(config, null, 2);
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

function formatOf(meta: AgentMcpMeta): string {
  if (meta.isToml) return 'TOML';
  return isJsonc(meta) ? 'JSONC' : 'JSON';
}

function isJsonc(meta: AgentMcpMeta): boolean {
  return !meta.isToml && meta.configPath.endsWith('.jsonc');
}

function isConfigObject(value: unknown): value is ConfigObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
