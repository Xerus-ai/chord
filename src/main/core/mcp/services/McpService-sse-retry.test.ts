/**
 * What a failed save remembers for its retry must not outlive it: once the files or the server
 * have changed, they decide whether a server is SSE or HTTP.
 */
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServer, RawServerEntry } from '@shared/mcp/types';
import { McpService } from './McpService';

const SSE_URL = 'https://example.com/sse';
const HTTP_URL = 'https://example.com/mcp';
const BROKEN = '{"mcpServers": {';

const FILES = {
  claude: ['.claude.json'],
  cursor: ['.cursor', 'mcp.json'],
  copilot: ['.copilot', 'mcp-config.json'],
};
type Agent = keyof typeof FILES;

let home: string;
let service: McpService;

async function write(agent: Agent, content: string): Promise<void> {
  const file = path.join(home, ...FILES[agent]);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

async function writeDocs(agent: Agent, docs?: RawServerEntry): Promise<void> {
  await write(agent, JSON.stringify({ mcpServers: docs ? { docs } : {} }));
}

async function readDocs(agent: Agent): Promise<unknown> {
  const file = path.join(home, ...FILES[agent]);
  return JSON.parse(await fs.readFile(file, 'utf-8')).mcpServers.docs;
}

function docsAt(url: string, providers: string[]): McpServer {
  return { name: 'docs', transport: 'http', url, providers };
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-sse-retry-'));
  service = new McpService(home);
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('McpService.saveServer after a save that failed', () => {
  it.each(['http', 'sse'] as const)('goes by a type set to %s by hand since', async (type) => {
    const before = type === 'http' ? { type: 'sse', url: SSE_URL } : undefined;
    await writeDocs('claude', before);
    await write('copilot', BROKEN);
    const docs = docsAt(HTTP_URL, ['claude', 'copilot']);
    await expect(service.saveServer(docs)).rejects.toThrow(/copilot/);
    await writeDocs('claude', { type, url: HTTP_URL });
    await writeDocs('copilot');

    await service.saveServer(docs);

    expect(await readDocs('claude')).toEqual({ type, url: HTTP_URL });
    expect(await readDocs('copilot')).toEqual({ type, url: HTTP_URL, tools: ['*'] });
  });

  it('writes HTTP once the SSE server was saved as a command', async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await write('copilot', BROKEN);
    const providers = ['claude', 'copilot'];
    const local: McpServer = { name: 'docs', transport: 'stdio', command: 'npx', providers };
    await expect(service.saveServer(local)).rejects.toThrow(/copilot/);
    await writeDocs('copilot');

    await service.saveServer(docsAt(HTTP_URL, providers));

    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
    expect(await readDocs('copilot')).toEqual({ type: 'http', url: HTTP_URL, tools: ['*'] });
  });

  it('writes another server of the same name as HTTP after a move that was given up', async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await write('copilot', BROKEN);
    await expect(service.saveServer(docsAt(SSE_URL, ['copilot']), ['claude'])).rejects.toThrow(
      /copilot/
    );
    await writeDocs('copilot');

    await service.saveServer(docsAt(HTTP_URL, ['claude']));

    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
  });

  it('still knows the SSE server at a second retry', async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await write('copilot', BROKEN);
    const moved = docsAt(SSE_URL, ['copilot']);
    await expect(service.saveServer(moved, ['claude'])).rejects.toThrow(/copilot/);
    await expect(service.saveServer(moved, ['claude'])).rejects.toThrow(/copilot/);
    await writeDocs('copilot');

    await service.saveServer(moved, ['claude']);

    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  it("goes by Claude's SSE entry once Codex was edited by hand, as the error asked", async () => {
    const codexToml = path.join(home, '.codex', 'config.toml');
    await fs.mkdir(path.dirname(codexToml));
    await fs.writeFile(codexToml, `[mcp_servers.docs]\nurl = "${HTTP_URL}"\n`);
    await writeDocs('claude', { type: 'sse', url: HTTP_URL });
    const save = service.saveServer(docsAt(SSE_URL, ['claude', 'codex']));
    await expect(save).rejects.toThrow(/codex: .* yourself/);
    await fs.writeFile(codexToml, `[mcp_servers.docs]\nurl = "${SSE_URL}"\n`);

    await service.saveServer(docsAt(SSE_URL, ['claude', 'codex', 'copilot']));

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  it('keeps it when the URL is set back after the save of a new one failed', async () => {
    const codexToml = path.join(home, '.codex', 'config.toml');
    await fs.mkdir(path.dirname(codexToml));
    await fs.writeFile(codexToml, `[mcp_servers.docs]\nurl = "${SSE_URL}"\n`);
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    const save = service.saveServer(docsAt(HTTP_URL, ['claude', 'codex']));
    await expect(save).rejects.toThrow(/codex: .* yourself/);

    await service.saveServer(docsAt(SSE_URL, ['claude', 'codex']));

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: SSE_URL });
  });

  it('goes by what Chord wrote itself when that config breaks before it is read again', async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await writeDocs('cursor', { url: SSE_URL });
    await service.saveServer(docsAt(HTTP_URL, ['claude', 'cursor']));
    await write('claude', BROKEN);

    const save = service.saveServer(docsAt(HTTP_URL, ['claude', 'cursor', 'copilot']));

    await expect(save).rejects.toThrow(/copilot: .*config of claude/);
  });

  it('still knows it when another config breaks before the retry', async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await write('copilot', BROKEN);
    const moved = docsAt(SSE_URL, ['copilot']);
    await expect(service.saveServer(moved, ['claude'])).rejects.toThrow(/copilot/);
    await writeDocs('copilot');
    await write('claude', BROKEN);
    await expect(service.saveServer(moved, ['claude'])).rejects.toThrow(/claude/);
    await writeDocs('claude');

    await service.saveServer(moved, ['claude']);

    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  it('keeps an SSE entry the save did not reach though another entry was edited since', async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await writeDocs('cursor', { url: SSE_URL });
    await service.loadAll();
    await write('claude', BROKEN);
    const docs = docsAt(HTTP_URL, ['claude', 'cursor']);
    await expect(service.saveServer(docs)).rejects.toThrow(/claude/);
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await writeDocs('cursor', { url: HTTP_URL, disabled: true });

    await service.saveServer(docs);

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: HTTP_URL });
  });

  it('does not guess when a config that was read as SSE since then breaks', async () => {
    await write('copilot', BROKEN);
    await expect(service.saveServer(docsAt(SSE_URL, ['copilot']))).rejects.toThrow(/copilot/);
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await writeDocs('copilot');
    await service.loadAll();
    await write('claude', BROKEN);

    const save = service.saveServer(docsAt(SSE_URL, ['claude', 'copilot']));

    await expect(save).rejects.toThrow(/copilot: .*config of claude/);
    const copilotJson = await fs.readFile(path.join(home, ...FILES.copilot), 'utf-8');
    expect(JSON.parse(copilotJson)).toEqual({ mcpServers: {} });
  });
});

describe('McpService.saveServer with an agent that finds the transport itself', () => {
  it('writes OpenCode, which needs no answer, beside an SSE config that broke', async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await writeDocs('cursor', { url: SSE_URL });
    await service.loadAll();
    await write('claude', BROKEN);

    const save = service.saveServer(docsAt(SSE_URL, ['claude', 'cursor', 'opencode']));

    await expect(save).rejects.toThrow(/^Failed to update MCP config for claude: /);
    await expect(save).rejects.toHaveProperty('errors.length', 1);
    const file = path.join(home, '.config', 'opencode', 'opencode.json');
    expect(JSON.parse(await fs.readFile(file, 'utf-8')).mcp.docs).toMatchObject({
      type: 'remote',
      url: SSE_URL,
    });
  });

  it("does not make another agent's URL an SSE one because the old URL was", async () => {
    await writeDocs('claude', { type: 'sse', url: SSE_URL });
    await writeDocs('cursor', { url: HTTP_URL });

    await service.saveServer(docsAt(HTTP_URL, ['claude', 'cursor']));

    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
    expect(await readDocs('cursor')).toEqual({ url: HTTP_URL, headers: {} });
  });
});
