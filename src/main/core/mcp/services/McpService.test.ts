import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as toml from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServer } from '@shared/mcp/types';
import { McpConfigParseError } from '../utils/config-io';
import { McpService } from './McpService';

// A truncated ~/.claude.json, as left by a CLI caught mid-write: the account, the
// per-project state and an existing server are all in it.
const TRUNCATED_CLAUDE_JSON =
  '{\n  "oauthAccount": {"emailAddress": "dev@example.com"},\n  "projects": {"/repo": ' +
  '{"allowedTools": ["Bash"]}},\n  "mcpServers": {"github": {"command": "gh-mcp"}';

let home: string;
let service: McpService;

const claudeJson = () => path.join(home, '.claude.json');
const cursorJson = () => path.join(home, '.cursor', 'mcp.json');

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(file, 'utf-8'));
}

function stdioServer(name: string, providers: string[]): McpServer {
  return { name, transport: 'stdio', command: 'npx', args: ['-y', name], providers };
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-home-'));
  service = new McpService(home);
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('McpService.saveServer', () => {
  it('rejects on a truncated ~/.claude.json and leaves it byte-for-byte unchanged', async () => {
    await fs.writeFile(claudeJson(), TRUNCATED_CLAUDE_JSON);

    const save = service.saveServer(stdioServer('new-server', ['claude']));

    await expect(save).rejects.toThrow(claudeJson());
    expect(await fs.readFile(claudeJson(), 'utf-8')).toBe(TRUNCATED_CLAUDE_JSON);
  });

  it('rejects on a 0-byte ~/.claude.json (a CLI mid-write) and leaves it at 0 bytes', async () => {
    await fs.writeFile(claudeJson(), '');

    await expect(service.saveServer(stdioServer('new-server', ['claude']))).rejects.toThrow(
      claudeJson()
    );
    expect(await fs.readFile(claudeJson(), 'utf-8')).toBe('');
  });

  it("rejects with each failing agent's own error", async () => {
    await fs.writeFile(claudeJson(), TRUNCATED_CLAUDE_JSON);

    const error = await service
      .saveServer(stdioServer('new-server', ['claude']))
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(AggregateError);
    const causes = (error as AggregateError).errors;
    expect(causes).toHaveLength(1);
    expect(causes[0]).toBeInstanceOf(McpConfigParseError);
  });

  it('still updates the other agents and names the unreadable one', async () => {
    await fs.writeFile(claudeJson(), TRUNCATED_CLAUDE_JSON);

    const save = service.saveServer(stdioServer('new-server', ['cursor']));

    await expect(save).rejects.toThrow(/claude/);
    expect(await fs.readFile(claudeJson(), 'utf-8')).toBe(TRUNCATED_CLAUDE_JSON);
    const cursor = await readJson(cursorJson());
    expect(cursor.mcpServers).toHaveProperty('new-server');
  });

  it('keeps every other key of a valid ~/.claude.json', async () => {
    const original = {
      oauthAccount: { emailAddress: 'dev@example.com' },
      projects: { '/repo': { allowedTools: ['Bash'] } },
      mcpServers: { github: { command: 'gh-mcp' } },
    };
    await fs.writeFile(claudeJson(), JSON.stringify(original));

    await service.saveServer(stdioServer('new-server', ['claude', 'cursor']));

    const claude = await readJson(claudeJson());
    expect(claude.oauthAccount).toEqual(original.oauthAccount);
    expect(claude.projects).toEqual(original.projects);
    expect(claude.mcpServers).toHaveProperty('github');
    expect(claude.mcpServers).toHaveProperty('new-server');
    expect((await readJson(cursorJson())).mcpServers).toHaveProperty('new-server');
  });

  it('removes the server from the deselected agents and creates no other files', async () => {
    await fs.writeFile(
      claudeJson(),
      JSON.stringify({ mcpServers: { shared: { command: 'npx' }, other: { command: 'y' } } })
    );

    await service.saveServer(stdioServer('shared', ['cursor']), ['claude']);

    expect((await readJson(claudeJson())).mcpServers).toEqual({ other: { command: 'y' } });
    expect((await readJson(cursorJson())).mcpServers).toHaveProperty('shared');
    expect((await fs.readdir(home)).sort()).toEqual(['.claude.json', '.cursor']);
  });

  it('keeps the entry of an agent whose config was blank when the list was loaded', async () => {
    const cursorConfig = JSON.stringify({
      mcpServers: { shared: { command: 'cursor-only', env: { TOKEN: 'k' } } },
    });
    await fs.writeFile(
      claudeJson(),
      JSON.stringify({ mcpServers: { shared: { command: 'npx' } } })
    );
    await fs.mkdir(path.dirname(cursorJson()));
    await fs.writeFile(cursorJson(), '');
    const [listed] = (await service.loadAll()).installed;
    expect(listed.providers).toEqual(['claude']);
    await fs.writeFile(cursorJson(), cursorConfig);

    await service.saveServer({ ...listed, command: 'bunx' }, []);

    expect(await fs.readFile(cursorJson(), 'utf-8')).toBe(cursorConfig);
    expect((await readJson(claudeJson())).mcpServers).toEqual({ shared: { command: 'bunx' } });
  });

  it('keeps the entry an agent already has when the same name is added to another', async () => {
    const cursorConfig = JSON.stringify({ mcpServers: { shared: { command: 'cursor-only' } } });
    await fs.mkdir(path.dirname(cursorJson()));
    await fs.writeFile(cursorJson(), cursorConfig);

    await service.saveServer(stdioServer('shared', ['claude']));

    expect((await readJson(claudeJson())).mcpServers).toHaveProperty('shared');
    expect(await fs.readFile(cursorJson(), 'utf-8')).toBe(cursorConfig);
  });

  it('saves to the selected agent when an agent not selected has a blank config', async () => {
    await fs.mkdir(path.dirname(cursorJson()));
    await fs.writeFile(cursorJson(), '');

    await service.saveServer(stdioServer('new-server', ['claude']));

    expect((await readJson(claudeJson())).mcpServers).toHaveProperty('new-server');
    expect(await fs.readFile(cursorJson(), 'utf-8')).toBe('');
  });

  it('writes only the selected agent for a name every object inherits', async () => {
    await service.saveServer(stdioServer('constructor', ['claude']));

    expect(await fs.readdir(home)).toEqual(['.claude.json']);
  });

  it("keeps Codex's own HTTP entry, which Chord cannot write, when another agent is added", async () => {
    const codexToml = path.join(home, '.codex', 'config.toml');
    const original = '[mcp_servers.docs]\nurl = "https://example.com/mcp"\n';
    await fs.mkdir(path.dirname(codexToml));
    await fs.writeFile(codexToml, original);
    const [docs] = (await service.loadAll()).installed;

    await service.saveServer({ ...docs, providers: [...docs.providers, 'claude'] });

    expect((await readJson(claudeJson())).mcpServers).toHaveProperty('docs');
    expect(await fs.readFile(codexToml, 'utf-8')).toBe(original);

    // A new URL cannot reach Codex, so the save says so.
    await expect(service.saveServer({ ...docs, url: 'https://example.com/new' })).rejects.toThrow(
      /codex/
    );
    expect(await fs.readFile(codexToml, 'utf-8')).toBe(original);
  });

  it('shares an HTTP server whose headers only the other agent states', async () => {
    const codexToml = path.join(home, '.codex', 'config.toml');
    const url = 'https://example.com/mcp';
    const original = `[mcp_servers.docs]\nurl = "${url}"\nbearer_token_env_var = "DOCS_TOKEN"\n`;
    await fs.mkdir(path.dirname(codexToml));
    await fs.writeFile(codexToml, original);
    const docs = { type: 'http', url, headers: { Authorization: 'Bearer t' } };
    await fs.writeFile(claudeJson(), JSON.stringify({ mcpServers: { docs } }));
    const [loaded] = (await service.loadAll()).installed;
    expect(loaded.providers.sort()).toEqual(['claude', 'codex']);

    await service.saveServer({ ...loaded, providers: [...loaded.providers, 'cursor'] });

    expect((await readJson(cursorJson())).mcpServers).toHaveProperty('docs');
    expect(await fs.readFile(codexToml, 'utf-8')).toBe(original);
  });

  // OpenCode names the variables `environment`; Chord used to write them as `env`.
  it.each(['environment', 'env'])(
    'keeps the credentials an OpenCode server holds under %s when it is saved unchanged',
    async (key) => {
      const opencodeJson = path.join(home, '.config', 'opencode', 'opencode.json');
      const server = { type: 'local', command: ['npx', '-y', 'docs'], enabled: true };
      await fs.mkdir(path.dirname(opencodeJson), { recursive: true });
      await fs.writeFile(
        opencodeJson,
        JSON.stringify({ mcp: { docs: { ...server, [key]: { TOKEN: 't' } } } })
      );

      const [loaded] = (await service.loadAll()).installed;
      expect(loaded.env).toEqual({ TOKEN: 't' });
      await service.saveServer(loaded);

      expect((await readJson(opencodeJson)).mcp).toEqual({
        docs: { ...server, environment: { TOKEN: 't' } },
      });
    }
  );

  it('rejects adding an HTTP server to an agent that cannot hold one', async () => {
    const save = service.saveServer({
      name: 'docs',
      transport: 'http',
      url: 'https://example.com/mcp',
      providers: ['codex'],
    });

    await expect(save).rejects.toThrow(/codex/);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it('rejects an empty or unsafe server name', async () => {
    await expect(service.saveServer(stdioServer('', ['claude']))).rejects.toThrow(
      'Invalid server name'
    );
    await expect(service.saveServer(stdioServer('my server/hack', ['claude']))).rejects.toThrow(
      'Invalid server name'
    );
  });
});

describe('McpService.saveServer on an entry the agent already has', () => {
  const codexToml = () => path.join(home, '.codex', 'config.toml');
  const opencodeJson = () => path.join(home, '.config', 'opencode', 'opencode.json');
  const copilotJson = () => path.join(home, '.copilot', 'mcp-config.json');

  async function write(file: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  async function loadOne(): Promise<McpServer> {
    const { installed } = await service.loadAll();
    expect(installed).toHaveLength(1);
    return installed[0];
  }

  const codexServers = async () => toml.parse(await fs.readFile(codexToml(), 'utf-8')).mcp_servers;

  it('keeps a Codex server disabled, with its timeout', async () => {
    await write(
      codexToml(),
      '[mcp_servers.docs]\ncommand = "npx"\nargs = ["old"]\nenabled = false\nstartup_timeout_sec = 90\n'
    );

    await service.saveServer({ ...(await loadOne()), args: ['new'] });

    expect(await codexServers()).toEqual({
      docs: { command: 'npx', args: ['new'], enabled: false, startup_timeout_sec: 90 },
    });
  });

  it('keeps OpenCode servers disabled, local and remote', async () => {
    const mcp = {
      local: { type: 'local', command: ['npx', 'old'], enabled: false, timeout: 9000 },
      remote: { type: 'remote', url: 'https://old.example.com', enabled: false, oauth: false },
    };
    await write(opencodeJson(), JSON.stringify({ mcp }));
    const { installed } = await service.loadAll();
    const byName = (name: string) => installed.find((server) => server.name === name)!;

    await service.saveServer({ ...byName('local'), args: ['new'] });
    await service.saveServer({ ...byName('remote'), url: 'https://new.example.com' });

    expect((await readJson(opencodeJson())).mcp).toEqual({
      local: { type: 'local', command: ['npx', 'new'], enabled: false, timeout: 9000 },
      remote: {
        type: 'remote',
        url: 'https://new.example.com',
        headers: { Accept: 'application/json, text/event-stream' },
        enabled: false,
        oauth: false,
      },
    });
  });

  it('does not widen the tools a Copilot server is limited to', async () => {
    const docs = { type: 'local', command: 'npx', args: ['old'], tools: ['read'] };
    await write(copilotJson(), JSON.stringify({ mcpServers: { docs } }));

    await service.saveServer({ ...(await loadOne()), args: ['new'] });

    expect((await readJson(copilotJson())).mcpServers).toEqual({
      docs: { type: 'local', command: 'npx', args: ['new'], tools: ['read'] },
    });
  });

  it('writes the new URL of a Gemini server beside its own fields', async () => {
    const gemini = path.join(home, '.gemini', 'settings.json');
    const docs = { httpUrl: 'https://old.example.com', timeout: 9000, trust: true };
    await write(gemini, JSON.stringify({ mcpServers: { docs } }));

    await service.saveServer({ ...(await loadOne()), url: 'https://new.example.com' });

    const headers = { Accept: 'application/json, text/event-stream' };
    expect((await readJson(gemini)).mcpServers).toEqual({
      docs: { ...docs, httpUrl: 'https://new.example.com', headers },
    });
  });

  it('removes the arguments, env and headers cleared in the form', async () => {
    const local = { command: 'npx', args: ['a'], env: { KEY: 'k' }, timeout: 5 };
    const hosted = { type: 'http', url: 'https://example.com', headers: { 'X-Key': 'k' } };
    await write(claudeJson(), JSON.stringify({ mcpServers: { local, hosted } }));

    await service.saveServer({
      name: 'local',
      transport: 'stdio',
      command: 'npx',
      providers: ['claude'],
    });
    await service.saveServer({
      name: 'hosted',
      transport: 'http',
      url: 'https://example.com',
      providers: ['claude'],
    });

    expect((await readJson(claudeJson())).mcpServers).toEqual({
      local: { command: 'npx', timeout: 5 },
      hosted: { type: 'http', url: 'https://example.com' },
    });
  });

  it("does not copy one agent's own fields to another", async () => {
    await write(codexToml(), '[mcp_servers.docs]\ncommand = "npx"\nenabled = false\n');

    await service.saveServer({ ...(await loadOne()), providers: ['codex', 'claude'] });

    expect((await readJson(claudeJson())).mcpServers).toEqual({ docs: { command: 'npx' } });
    expect(await codexServers()).toEqual({ docs: { command: 'npx', enabled: false } });
  });

  // Codex refuses its whole config over an HTTP field on a stdio server.
  it('drops the fields of the old transport when it changes, and stays disabled', async () => {
    await write(
      codexToml(),
      '[mcp_servers.docs]\nurl = "https://example.com"\nbearer_token_env_var = "T"\n' +
        'http_headers_helper = "/bin/token"\nhttp_headers_helper_env_vars = ["T"]\n' +
        'enabled = false\ntool_timeout_sec = 30\n'
    );
    const docs = { type: 'stdio', command: 'npx', cwd: '/repo', disabled: true };
    await write(cursorJson(), JSON.stringify({ mcpServers: { docs } }));

    await service.saveServer(stdioServer('docs', ['codex', 'cursor']));
    expect(await codexServers()).toEqual({
      docs: { command: 'npx', args: ['-y', 'docs'], enabled: false, tool_timeout_sec: 30 },
    });
    expect((await readJson(cursorJson())).mcpServers).toEqual({
      docs: { ...docs, args: ['-y', 'docs'] },
    });

    await service.saveServer({
      name: 'docs',
      transport: 'http',
      url: 'https://example.com',
      providers: ['cursor'],
    });
    expect((await readJson(cursorJson())).mcpServers).toEqual({
      docs: { url: 'https://example.com', headers: {}, disabled: true },
    });
  });
});

describe('McpService.removeServer', () => {
  it('rejects on an invalid config instead of skipping it, leaving it unchanged', async () => {
    await fs.writeFile(claudeJson(), TRUNCATED_CLAUDE_JSON);

    await expect(service.removeServer('github')).rejects.toThrow(claudeJson());
    expect(await fs.readFile(claudeJson(), 'utf-8')).toBe(TRUNCATED_CLAUDE_JSON);
  });

  it('removes the server from every agent config that has it', async () => {
    await fs.writeFile(
      claudeJson(),
      JSON.stringify({
        theme: 'dark',
        mcpServers: { gone: { command: 'x' }, keep: { command: 'y' } },
      })
    );
    await fs.mkdir(path.dirname(cursorJson()));
    await fs.writeFile(cursorJson(), JSON.stringify({ mcpServers: { gone: { command: 'x' } } }));

    await service.removeServer('gone');

    expect(await readJson(claudeJson())).toEqual({
      theme: 'dark',
      mcpServers: { keep: { command: 'y' } },
    });
    expect((await readJson(cursorJson())).mcpServers).toEqual({});
  });
});

describe('McpService.loadAll', () => {
  it('merges servers across agents by name', async () => {
    await fs.writeFile(
      claudeJson(),
      JSON.stringify({ mcpServers: { shared: { command: 'npx' } } })
    );
    await fs.mkdir(path.dirname(cursorJson()));
    await fs.writeFile(
      cursorJson(),
      JSON.stringify({ mcpServers: { shared: { command: 'npx' } } })
    );

    const { installed } = await service.loadAll();

    expect(installed).toHaveLength(1);
    expect(installed[0].name).toBe('shared');
    expect(installed[0].transport).toBe('stdio');
    expect(installed[0].providers.sort()).toEqual(['claude', 'cursor']);
  });

  // The form sends env and headers back as loaded, and a save takes text only.
  it('reads the numbers and booleans of a hand-written config as text', async () => {
    const local = { command: 'npx', env: { PORT: 3000, DEBUG: false, KEY: 'k' } };
    const hosted = { type: 'http', url: 'https://example.com', headers: { 'X-Version': 2 } };
    await fs.writeFile(claudeJson(), JSON.stringify({ mcpServers: { local, hosted } }));

    const { installed } = await service.loadAll();

    expect(installed.map(({ env, headers }) => ({ env, headers }))).toEqual([
      { env: { PORT: '3000', DEBUG: 'false', KEY: 'k' }, headers: undefined },
      { env: undefined, headers: { 'X-Version': '2' } },
    ]);
  });
});
