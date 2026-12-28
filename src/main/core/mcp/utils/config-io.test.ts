import { writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentMcpMeta, ServerMap } from '@shared/mcp/types';
import {
  McpConfigConflictError,
  McpConfigParseError,
  readServers,
  updateServers,
} from './config-io';

let dir: string;

function makeMeta(overrides: Partial<AgentMcpMeta> = {}): AgentMcpMeta {
  return {
    agentId: 'claude',
    configPath: path.join(dir, '.claude.json'),
    serversPath: ['mcpServers'],
    template: { mcpServers: {} },
    isToml: false,
    adapter: 'passthrough',
    ...overrides,
  };
}

function tomlMeta(): AgentMcpMeta {
  return makeMeta({
    agentId: 'codex',
    configPath: path.join(dir, '.codex', 'config.toml'),
    serversPath: ['mcp_servers'],
    template: { mcp_servers: {} },
    isToml: true,
    adapter: 'codex',
  });
}

const addServer =
  (name: string, entry: ServerMap[string]) =>
  (servers: ServerMap): ServerMap => ({ ...servers, [name]: entry });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-config-io-'));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('readServers', () => {
  it('extracts the servers at the path of a JSON config', async () => {
    const meta = makeMeta();
    await fs.writeFile(meta.configPath, JSON.stringify({ mcpServers: { s1: { command: 'npx' } } }));
    expect(await readServers(meta)).toEqual({ s1: { command: 'npx' } });
  });

  it('returns no servers when the file does not exist or is empty', async () => {
    const meta = makeMeta();
    expect(await readServers(meta)).toEqual({});
    await fs.writeFile(meta.configPath, '  \n');
    expect(await readServers(meta)).toEqual({});
  });

  it('follows a nested servers path', async () => {
    const meta = makeMeta({ serversPath: ['settings', 'mcp', 'servers'] });
    await fs.writeFile(
      meta.configPath,
      JSON.stringify({ settings: { mcp: { servers: { s1: { command: 'x' } } } } })
    );
    expect(await readServers(meta)).toEqual({ s1: { command: 'x' } });
  });

  it('reads a TOML config', async () => {
    const meta = tomlMeta();
    await fs.mkdir(path.dirname(meta.configPath), { recursive: true });
    await fs.writeFile(meta.configPath, '[mcp_servers.myserver]\ncommand = "npx"\n');
    expect((await readServers(meta)).myserver.command).toBe('npx');
  });

  it('throws McpConfigParseError naming the file for invalid JSON', async () => {
    const meta = makeMeta();
    await fs.writeFile(meta.configPath, '{"oauthAccount": {"email": "a@b.c"}, "projects": {');
    const read = readServers(meta);
    await expect(read).rejects.toBeInstanceOf(McpConfigParseError);
    await expect(read).rejects.toThrow(meta.configPath);
  });

  it('reads a JSON config with comments and trailing commas', async () => {
    const meta = makeMeta();
    await fs.writeFile(
      meta.configPath,
      '{\n  // servers\n  "mcpServers": { "s1": { "command": "npx" }, },\n}\n'
    );
    expect(await readServers(meta)).toEqual({ s1: { command: 'npx' } });
  });

  it('names the position of a parse error without quoting the config, which holds keys', async () => {
    const json = makeMeta();
    await fs.writeFile(json.configPath, '{\n  "env": { "API_KEY": "sk-secret" ]\n');
    const codex = tomlMeta();
    await fs.mkdir(path.dirname(codex.configPath), { recursive: true });
    await fs.writeFile(codex.configPath, 'model = "o3"\nAPI_KEY = "sk-secret" oops\n');

    for (const meta of [json, codex]) {
      const error = await readServers(meta).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(McpConfigParseError);
      expect((error as Error).message).toContain('line 2');
      expect((error as Error).message).not.toContain('sk-secret');
    }
  });

  it('throws McpConfigParseError for invalid TOML', async () => {
    const meta = tomlMeta();
    await fs.mkdir(path.dirname(meta.configPath), { recursive: true });
    await fs.writeFile(meta.configPath, '[mcp_servers.broken\ncommand = ');
    await expect(readServers(meta)).rejects.toBeInstanceOf(McpConfigParseError);
  });
});

describe('updateServers', () => {
  it('keeps every key outside the servers path', async () => {
    const meta = makeMeta();
    await fs.writeFile(
      meta.configPath,
      JSON.stringify({ theme: 'dark', mcpServers: { old: { command: 'old' } }, list: [1, 2] })
    );

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    expect(JSON.parse(await fs.readFile(meta.configPath, 'utf-8'))).toEqual({
      theme: 'dark',
      mcpServers: { old: { command: 'old' }, s1: { command: 'npx' } },
      list: [1, 2],
    });
  });

  it('creates the file and its directory from the template when absent', async () => {
    const meta = makeMeta({ configPath: path.join(dir, '.cursor', 'mcp.json') });

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    expect(JSON.parse(await fs.readFile(meta.configPath, 'utf-8'))).toEqual({
      mcpServers: { s1: { command: 'npx' } },
    });
  });

  it('changes only the edited entry of a commented config, keeping the rest as written', async () => {
    const meta = makeMeta();
    const original = [
      '{',
      '  // keep me',
      '  "theme":   "dark",',
      '  "mcpServers": {',
      '    // why this server is here',
      '    "old": { "command": "old" }',
      '  }',
      '}',
      '',
    ].join('\n');
    await fs.writeFile(meta.configPath, original);

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    const added = await fs.readFile(meta.configPath, 'utf-8');
    expect(added).toContain('  // keep me\n  "theme":   "dark",\n');
    expect(added).toContain('    // why this server is here\n');
    expect(await readServers(meta)).toEqual({ old: { command: 'old' }, s1: { command: 'npx' } });

    await updateServers(meta, ({ s1: _s1, ...rest }) => rest);

    const removed = await fs.readFile(meta.configPath, 'utf-8');
    expect(removed).toContain('    // why this server is here\n');
    expect(await readServers(meta)).toEqual({ old: { command: 'old' } });
  });

  it('leaves valid JSON when removing any entry of a config with trailing commas', async () => {
    const meta = makeMeta();
    const one = '{\n  "theme": "dark",\n  "mcpServers": { "s1": { "command": "npx" }, },\n}\n';
    await fs.writeFile(meta.configPath, one);
    await updateServers(meta, () => ({}));
    expect(await readServers(meta)).toEqual({});
    expect(await fs.readFile(meta.configPath, 'utf-8')).toContain('"theme": "dark"');

    const two = '{ "mcpServers": { "s1": { "command": "a" }, "s2": { "command": "b" }, }, }';
    for (const gone of ['s1', 's2']) {
      await fs.writeFile(meta.configPath, two);
      await updateServers(meta, (servers) =>
        Object.fromEntries(Object.entries(servers).filter(([name]) => name !== gone))
      );
      expect(Object.keys(await readServers(meta))).toEqual([gone === 's1' ? 's2' : 's1']);
    }
    await fs.writeFile(meta.configPath, two);
    await updateServers(meta, () => ({}));
    expect(await readServers(meta)).toEqual({});
  });

  it('rejects an edit that would not take effect and leaves the file unchanged', async () => {
    // Readers use the last of two duplicate keys, an edit lands in the first.
    const meta = makeMeta();
    const duplicated =
      '{"mcpServers": {"a": {"command": "a"}}, "mcpServers": {"b": {"command": "b"}}}';
    await fs.writeFile(meta.configPath, duplicated);

    await expect(updateServers(meta, addServer('s1', { command: 'npx' }))).rejects.toBeInstanceOf(
      McpConfigParseError
    );
    expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(duplicated);
  });

  it('writes a TOML config, keeping its other keys', async () => {
    const meta = tomlMeta();
    await fs.mkdir(path.dirname(meta.configPath), { recursive: true });
    await fs.writeFile(meta.configPath, 'model = "o3"\n');

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    expect(await fs.readFile(meta.configPath, 'utf-8')).toContain('model = "o3"');
    expect((await readServers(meta)).s1.command).toBe('npx');
  });

  it('rejects an invalid JSON file and leaves it byte-for-byte unchanged', async () => {
    const meta = makeMeta();
    const truncated = '{"oauthAccount": {"email": "a@b.c"}, "projects": {"/repo": {"allowedTo';
    await fs.writeFile(meta.configPath, truncated);

    await expect(updateServers(meta, addServer('s1', { command: 'npx' }))).rejects.toBeInstanceOf(
      McpConfigParseError
    );

    expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(truncated);
    expect(await fs.readdir(dir)).toEqual(['.claude.json']);
  });

  it('rejects an invalid TOML file and leaves it unchanged', async () => {
    const meta = tomlMeta();
    await fs.mkdir(path.dirname(meta.configPath), { recursive: true });
    const broken = 'model = "o3"\n[mcp_servers.x\n';
    await fs.writeFile(meta.configPath, broken);

    await expect(updateServers(meta, addServer('s1', { command: 'npx' }))).rejects.toBeInstanceOf(
      McpConfigParseError
    );

    expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(broken);
  });

  it('rejects an existing blank file, which a CLI may be writing, and leaves it alone', async () => {
    // A non-atomic writer truncates first: the file is 0 bytes until its content lands.
    const meta = makeMeta();
    for (const blank of ['', ' \n']) {
      await fs.writeFile(meta.configPath, blank);

      await expect(updateServers(meta, addServer('s1', { command: 'npx' }))).rejects.toBeInstanceOf(
        McpConfigParseError
      );

      expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(blank);
    }
    expect(await fs.readdir(dir)).toEqual(['.claude.json']);
  });

  it('rejects a servers key that is not an object and leaves the file unchanged', async () => {
    const meta = makeMeta();
    for (const content of [
      '{"mcpServers": []}',
      '{"mcpServers": "x"}',
      '{"a": 1, "mcpServers": 3}',
    ]) {
      await fs.writeFile(meta.configPath, content);

      await expect(updateServers(meta, addServer('s1', { command: 'npx' }))).rejects.toThrow(
        /mcpServers/
      );

      expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(content);
    }
  });

  it('rejects a nested servers path whose parent is not an object', async () => {
    const meta = makeMeta({ serversPath: ['settings', 'mcp'] });
    const content = '{"settings": "dark"}';
    await fs.writeFile(meta.configPath, content);

    await expect(updateServers(meta, addServer('s1', { command: 'npx' }))).rejects.toThrow(
      McpConfigParseError
    );

    expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(content);
  });

  it('keeps entries under the servers key that are not server objects', async () => {
    const meta = makeMeta();
    await fs.writeFile(
      meta.configPath,
      JSON.stringify({ mcpServers: { note: 'keep me', old: { command: 'old' } } })
    );

    await updateServers(meta, (servers) => {
      expect(servers).toEqual({ old: { command: 'old' } });
      return { s1: { command: 'npx' } };
    });

    expect(JSON.parse(await fs.readFile(meta.configPath, 'utf-8'))).toEqual({
      mcpServers: { note: 'keep me', s1: { command: 'npx' } },
    });
  });

  it('keeps non-object entries under the servers key of a TOML config', async () => {
    const meta = tomlMeta();
    await fs.mkdir(path.dirname(meta.configPath), { recursive: true });
    await fs.writeFile(meta.configPath, '[mcp_servers]\nnote = "keep me"\n');

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    const written = await fs.readFile(meta.configPath, 'utf-8');
    expect(written).toContain('note = "keep me"');
    expect((await readServers(meta)).s1.command).toBe('npx');
  });

  it('leaves a blank file alone when there is nothing to change in it', async () => {
    const meta = makeMeta();
    await fs.writeFile(meta.configPath, '');

    await updateServers(meta, () => null);

    expect(await fs.readFile(meta.configPath, 'utf-8')).toBe('');
  });

  it('writes nothing when the change is null', async () => {
    await updateServers(makeMeta(), () => null);

    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('re-applies the change when another writer updates the file before the rename', async () => {
    const meta = makeMeta();
    await fs.writeFile(meta.configPath, JSON.stringify({ mcpServers: {} }));
    let calls = 0;

    await updateServers(meta, (servers) => {
      calls += 1;
      if (calls === 1) {
        // The agent's CLI rewrites its config while Chord holds the old content.
        const cliContent = { projects: { '/repo': {} }, mcpServers: { cli: { command: 'cli' } } };
        writeFileSync(meta.configPath, JSON.stringify(cliContent));
      }
      return addServer('s1', { command: 'npx' })(servers);
    });

    expect(calls).toBe(2);
    expect(JSON.parse(await fs.readFile(meta.configPath, 'utf-8'))).toEqual({
      projects: { '/repo': {} },
      mcpServers: { cli: { command: 'cli' }, s1: { command: 'npx' } },
    });
  });

  it('gives up with McpConfigConflictError when the file keeps changing', async () => {
    const meta = makeMeta();
    await fs.writeFile(meta.configPath, JSON.stringify({ mcpServers: {} }));
    let calls = 0;

    const update = updateServers(meta, (servers) => {
      calls += 1;
      writeFileSync(meta.configPath, JSON.stringify({ mcpServers: {}, rev: calls }));
      return addServer('s1', { command: 'npx' })(servers);
    });

    await expect(update).rejects.toBeInstanceOf(McpConfigConflictError);
    expect(calls).toBe(3);
    expect(JSON.parse(await fs.readFile(meta.configPath, 'utf-8'))).toEqual({
      mcpServers: {},
      rev: 3,
    });
    expect(await fs.readdir(dir)).toEqual(['.claude.json']);
  });
});
