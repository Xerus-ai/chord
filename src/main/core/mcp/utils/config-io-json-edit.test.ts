import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentMcpMeta, ServerMap } from '@shared/mcp/types';
import { McpConfigParseError, readServers, updateServers } from './config-io';

let dir: string;

function makeMeta(): AgentMcpMeta {
  return {
    agentId: 'claude',
    configPath: path.join(dir, '.claude.json'),
    serversPath: ['mcpServers'],
    template: { mcpServers: {} },
    isToml: false,
    adapter: 'passthrough',
  };
}

const addServer =
  (name: string, entry: ServerMap[string]) =>
  (servers: ServerMap): ServerMap => ({ ...servers, [name]: entry });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-json-edit-'));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('updateServers on a JSON config people and agents edit', () => {
  it('adds and removes an entry of a hand-written config, keeping the other lines as written', async () => {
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
    expect(added).toContain('    // why this server is here\n    "old": { "command": "old" }');
    expect(await readServers(meta)).toEqual({ old: { command: 'old' }, s1: { command: 'npx' } });

    await updateServers(meta, ({ s1: _s1, ...rest }) => rest);

    const removed = await fs.readFile(meta.configPath, 'utf-8');
    expect(removed).toBe(original);
    expect(await readServers(meta)).toEqual({ old: { command: 'old' } });
  });

  it('keeps values that share a line with the end of a comment', async () => {
    const meta = makeMeta();
    const original =
      '{\n  /* wall display is 27\n     wide, laptop 13" */ "url": "https://example.com/x",  "mcpServers": {}\n}\n';
    await fs.writeFile(meta.configPath, original);

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(
      original.replace('"mcpServers": {}', '"mcpServers": {"s1": {"command":"npx"}}')
    );
  });

  it('keeps the indentation of a config written by an agent', async () => {
    const meta = makeMeta();
    const before = { projects: { '/repo': { tools: ['Bash'] } }, mcpServers: {} };
    await fs.writeFile(meta.configPath, JSON.stringify(before, null, 2) + '\n');

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    const after = { ...before, mcpServers: { s1: { command: 'npx' } } };
    expect(await fs.readFile(meta.configPath, 'utf-8')).toBe(JSON.stringify(after, null, 2) + '\n');
  });

  it('keeps a one-line config on one line', async () => {
    const meta = makeMeta();
    await fs.writeFile(meta.configPath, '{"projects":{"/repo":{}},"mcpServers":{}}');

    await updateServers(meta, addServer('s1', { command: 'npx' }));

    const written = await fs.readFile(meta.configPath, 'utf-8');
    expect(written).not.toContain('\n');
    expect(JSON.parse(written)).toEqual({
      projects: { '/repo': {} },
      mcpServers: { s1: { command: 'npx' } },
    });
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
});
