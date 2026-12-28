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

function jsoncMeta(): AgentMcpMeta {
  return makeMeta({ configPath: path.join(dir, 'settings.jsonc') });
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

  it('throws McpConfigParseError for invalid JSONC', async () => {
    const meta = jsoncMeta();
    await fs.writeFile(meta.configPath, '{ // comment\n "mcpServers": { "a": ');
    await expect(readServers(meta)).rejects.toBeInstanceOf(McpConfigParseError);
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

  it('keeps the comments of a JSONC config', async () => {
    const meta = jsoncMeta();
    await fs.writeFile(meta.configPath, '{\n  // keep me\n  "mcpServers": {}\n}\n');

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    expect(await fs.readFile(meta.configPath, 'utf-8')).toContain('// keep me');
    expect(await readServers(meta)).toEqual({ s1: { command: 'npx' } });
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
