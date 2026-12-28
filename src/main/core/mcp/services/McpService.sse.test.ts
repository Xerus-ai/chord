/**
 * Chord's form shows an SSE server as `http`, the one transport it has for a URL. What the
 * agents' files say about SSE has to survive a save all the same (devstation-tv8n.256).
 */
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServer, ServerMap } from '@shared/mcp/types';
import { McpService } from './McpService';

const SSE_URL = 'https://example.com/sse';
const HTTP_URL = 'https://example.com/mcp';
const ACCEPT = 'application/json, text/event-stream';

const FILES = {
  claude: ['.claude.json'],
  cursor: ['.cursor', 'mcp.json'],
  gemini: ['.gemini', 'settings.json'],
  qwen: ['.qwen', 'settings.json'],
  copilot: ['.copilot', 'mcp-config.json'],
};
type Agent = keyof typeof FILES;

let home: string;
let service: McpService;

async function writeServers(agent: Agent, mcpServers: ServerMap): Promise<void> {
  const file = path.join(home, ...FILES[agent]);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ mcpServers }));
}

async function readDocs(agent: Agent): Promise<unknown> {
  const file = path.join(home, ...FILES[agent]);
  return JSON.parse(await fs.readFile(file, 'utf-8')).mcpServers.docs;
}

/** The server as the form gets it: loaded from the agents' files. */
async function loadDocs(): Promise<McpServer> {
  const { installed } = await service.loadAll();
  expect(installed.map(({ name }) => name)).toEqual(['docs']);
  return installed[0];
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-sse-'));
  service = new McpService(home);
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('McpService.saveServer with an SSE server', () => {
  it('keeps the type of a Claude SSE server', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });

    await service.saveServer({ ...(await loadDocs()), headers: { 'X-Key': 'k' } });

    expect(await readDocs('claude')).toEqual({
      type: 'sse',
      url: SSE_URL,
      headers: { 'X-Key': 'k' },
    });
  });

  it('keeps it when the URL is edited', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });

    await service.saveServer({ ...(await loadDocs()), url: 'https://example.org/sse' });

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: 'https://example.org/sse' });
  });

  it.each(['gemini', 'qwen'] as const)('keeps a bare url, which is SSE, in %s', async (agent) => {
    await writeServers(agent, { docs: { url: SSE_URL, headers: { 'X-Key': 'k' } } });

    await service.saveServer({ ...(await loadDocs()), headers: { 'X-Key': 'new' } });

    expect(await readDocs(agent)).toEqual({ url: SSE_URL, headers: { 'X-Key': 'new' } });
  });

  it('writes it as SSE for every agent it is shared with', async () => {
    await writeServers('gemini', { docs: { url: SSE_URL } });
    const docs = await loadDocs();

    await service.saveServer({ ...docs, providers: ['gemini', 'claude', 'cursor', 'copilot'] });

    expect(await readDocs('gemini')).toEqual({ url: SSE_URL });
    expect(await readDocs('claude')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await readDocs('cursor')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  it('keeps it when it moves to another agent', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });

    await service.saveServer({ ...(await loadDocs()), providers: ['gemini'] });

    expect(await readDocs('claude')).toBeUndefined();
    expect(await readDocs('gemini')).toEqual({ url: SSE_URL });
  });

  it('leaves each agent the transport it states when they disagree on one URL', async () => {
    await writeServers('claude', { docs: { type: 'http', url: HTTP_URL } });
    await writeServers('gemini', { docs: { url: HTTP_URL } });

    await service.saveServer({
      ...(await loadDocs()),
      providers: ['claude', 'gemini', 'copilot'],
    });

    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
    expect(await readDocs('gemini')).toEqual({ url: HTTP_URL });
    expect(await readDocs('copilot')).toEqual({ type: 'http', url: HTTP_URL, tools: ['*'] });
  });

  it('takes the transport of the saved URL, not of another URL under the same name', async () => {
    await writeServers('claude', { docs: { type: 'http', url: HTTP_URL } });
    await writeServers('gemini', { docs: { url: SSE_URL } });
    const docs = await loadDocs();
    expect(docs.url).toBe(HTTP_URL);

    await service.saveServer(docs);

    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
    expect(await readDocs('gemini')).toEqual({ httpUrl: HTTP_URL, headers: { Accept: ACCEPT } });
  });

  it('writes a server switched to a command without a transport', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });

    await service.saveServer({
      name: 'docs',
      transport: 'stdio',
      command: 'npx',
      providers: ['claude'],
    });

    expect(await readDocs('claude')).toEqual({ command: 'npx' });
  });

  it("does not report Codex's own entry for a server another agent holds as SSE", async () => {
    const codexToml = path.join(home, '.codex', 'config.toml');
    const original = `[mcp_servers.docs]\nurl = "${SSE_URL}"\n`;
    await fs.mkdir(path.dirname(codexToml));
    await fs.writeFile(codexToml, original);
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    const docs = await loadDocs();
    expect(docs.providers.sort()).toEqual(['claude', 'codex']);

    await service.saveServer(docs);

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await fs.readFile(codexToml, 'utf-8')).toBe(original);
  });
});
