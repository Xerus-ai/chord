import type { McpCatalogEntry, McpProvidersResponse, McpServer } from '@shared/mcp/types';
import type { KVEntry } from './KeyValueSection';

export type McpModalMode =
  | { type: 'add-catalog'; entry: McpCatalogEntry }
  | { type: 'add-custom' }
  /** `entry` is set when the installed server came from the catalog, so editing
   *  enforces the same required credentials that adding does. */
  | { type: 'edit'; server: McpServer; entry?: McpCatalogEntry };

/** Catalog entries declare credentials the server cannot run without — a blank one must block save. */
export function findMissingCredentials(requiredKeys: string[], entries: KVEntry[]): string[] {
  return requiredKeys.filter(
    (key) => !entries.some((entry) => entry.key === key && entry.value.trim().length > 0)
  );
}

/** The name of an already added server that adding this one would overwrite. */
export function findNameTaken(
  mode: McpModalMode,
  addedNames: string[],
  name: string
): string | undefined {
  if (mode.type !== 'add-custom') return undefined;
  return addedNames.find((added) => added === name.trim());
}

/** A save that failed for some agents; `updated` are the agents it changed all the same. */
export class McpSaveError extends Error {
  constructor(
    message: string,
    readonly updated: string[]
  ) {
    super(message);
    this.name = 'McpSaveError';
  }
}

/**
 * The selected agents a server of this transport is saved to. The selection itself is kept, so
 * going to http and back changes nothing. An agent whose own http server the form opened with
 * stays, though Chord cannot write one for it.
 */
export function agentsForTransport(
  selected: string[],
  transport: McpServer['transport'],
  opened: Pick<McpServer, 'transport' | 'providers'>,
  agents: McpProvidersResponse[]
): string[] {
  if (transport !== 'http') return selected;
  return selected.filter(
    (id) =>
      (agents.find((agent) => agent.id === id)?.supportsHttp ?? true) ||
      (opened.transport === 'http' && opened.providers.includes(id))
  );
}

/** The catalog entry backing this modal, if any — `add-custom` has none. */
export function getCatalogEntry(mode: McpModalMode): McpCatalogEntry | undefined {
  if (mode.type === 'add-catalog') return mode.entry;
  if (mode.type === 'edit') return mode.entry;
  return undefined;
}

export function getInitialState(mode: McpModalMode) {
  if (mode.type === 'edit') {
    const s = mode.server;
    return {
      name: s.name,
      transport: s.transport,
      command: s.command ?? '',
      args: s.args?.join('\n') ?? '',
      url: s.url ?? '',
      env: Object.entries(s.env ?? {}),
      headers: Object.entries(s.headers ?? {}),
      providers: s.providers,
    };
  }
  if (mode.type === 'add-catalog') {
    const cfg = mode.entry.defaultConfig;
    const isHttp = cfg.type === 'http' || ('url' in cfg && !('command' in cfg));
    const clearPlaceholders = (entries: [string, string][]): [string, string][] =>
      entries.map(([k, v]) => [k, typeof v === 'string' && v.startsWith('YOUR_') ? '' : v]);
    return {
      name: mode.entry.key,
      transport: (isHttp ? 'http' : 'stdio') as 'stdio' | 'http',
      command: (cfg.command as string) ?? '',
      args: Array.isArray(cfg.args) ? (cfg.args as string[]).join('\n') : '',
      url: (cfg.url as string) ?? '',
      env: clearPlaceholders(Object.entries((cfg.env as Record<string, string>) ?? {})),
      headers: clearPlaceholders(Object.entries((cfg.headers as Record<string, string>) ?? {})),
      providers: [] as string[],
    };
  }
  // add-custom
  return {
    name: '',
    transport: 'stdio' as const,
    command: '',
    args: '',
    url: '',
    env: [] as [string, string][],
    headers: [] as [string, string][],
    providers: [] as string[],
  };
}
