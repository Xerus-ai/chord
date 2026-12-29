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
  amp: ['.config', 'amp', 'settings.json'],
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
    await writeServers('qwen', { docs: { url: SSE_URL } });
    const docs = await loadDocs();

    await service.saveServer({
      ...docs,
      providers: ['qwen', 'gemini', 'claude', 'cursor', 'copilot'],
    });

    expect(await readDocs('qwen')).toEqual({ url: SSE_URL });
    expect(await readDocs('gemini')).toEqual({ url: SSE_URL });
    expect(await readDocs('claude')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await readDocs('cursor')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  // Gemini CLI tries HTTP first for a url without a type, so its entry proves neither.
  it("keeps Gemini's bare url but shares the server as HTTP, as the form shows it", async () => {
    await writeServers('gemini', { docs: { url: HTTP_URL } });

    await service.saveServer({ ...(await loadDocs()), providers: ['gemini', 'claude'] });

    expect(await readDocs('gemini')).toEqual({ url: HTTP_URL });
    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
  });

  it("keeps Cursor's bare url beside an SSE entry: Cursor finds the transport itself", async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await writeServers('cursor', { docs: { url: SSE_URL } });

    await service.saveServer({
      ...(await loadDocs()),
      providers: ['claude', 'cursor', 'copilot'],
    });

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await readDocs('cursor')).toEqual({ url: SSE_URL, headers: {} });
    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  it('keeps it when a save that failed for its agent is tried again', async () => {
    const claudeJson = path.join(home, '.claude.json');
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await writeServers('cursor', { docs: { url: SSE_URL } });
    const edited = { ...(await loadDocs()), url: 'https://example.org/sse' };
    const intact = await fs.readFile(claudeJson, 'utf-8');
    await fs.writeFile(claudeJson, intact.slice(0, -4));
    await expect(service.saveServer(edited)).rejects.toThrow(/claude/);
    expect(await readDocs('cursor')).toMatchObject({ url: edited.url });
    await fs.writeFile(claudeJson, intact);

    await service.saveServer(edited);

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: edited.url });
  });

  it('does not guess for a new agent while the config that would tell is unreadable', async () => {
    const claudeJson = path.join(home, '.claude.json');
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await writeServers('cursor', { docs: { url: SSE_URL } });
    const docs = await loadDocs();
    const intact = await fs.readFile(claudeJson, 'utf-8');
    await fs.writeFile(claudeJson, intact.slice(0, -4));

    const save = service.saveServer({ ...docs, providers: ['claude', 'cursor', 'gemini'] });

    await expect(save).rejects.toThrow(/gemini: .*claude/);
    await expect(fs.stat(path.join(home, '.gemini'))).rejects.toThrow('ENOENT');
  });

  it('leaves disagreeing agents their transports when a failed save is tried again', async () => {
    const claudeJson = path.join(home, '.claude.json');
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await writeServers('copilot', { docs: { type: 'http', url: SSE_URL } });
    const edited = { ...(await loadDocs()), url: 'https://example.org/sse' };
    const intact = await fs.readFile(claudeJson, 'utf-8');
    await fs.writeFile(claudeJson, intact.slice(0, -4));
    await expect(service.saveServer(edited)).rejects.toThrow(/claude/);
    await fs.writeFile(claudeJson, intact);

    await service.saveServer(edited);

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: edited.url });
    expect(await readDocs('copilot')).toEqual({ type: 'http', url: edited.url, tools: ['*'] });
  });

  it('keeps it when it moves off an agent whose config broke since the load', async () => {
    const claudeJson = path.join(home, '.claude.json');
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    const moved = { ...(await loadDocs()), providers: ['copilot'] };
    const intact = await fs.readFile(claudeJson, 'utf-8');
    await fs.writeFile(claudeJson, intact.slice(0, -4));
    await expect(service.saveServer(moved, ['claude'])).rejects.toThrow(/claude/);
    await fs.writeFile(claudeJson, intact);

    await service.saveServer(moved, ['claude']);

    expect(JSON.parse(await fs.readFile(claudeJson, 'utf-8'))).toEqual({ mcpServers: {} });
    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  it('still writes a new HTTP server to the other agents beside a broken config', async () => {
    await fs.writeFile(path.join(home, '.claude.json'), '{"mcpServers": {');
    await service.loadAll();

    const save = service.saveServer({
      name: 'docs',
      transport: 'http',
      url: HTTP_URL,
      providers: ['claude', 'copilot'],
    });

    await expect(save).rejects.toThrow(/claude/);
    expect(await readDocs('copilot')).toEqual({ type: 'http', url: HTTP_URL, tools: ['*'] });
  });

  it('goes by the files as they are once a save reached all of them', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    const docs = await loadDocs();
    await service.saveServer(docs);
    await writeServers('claude', { docs: { type: 'http', url: SSE_URL } });

    await service.saveServer({ ...docs, providers: ['claude', 'copilot'] });

    expect(await readDocs('copilot')).toEqual({ type: 'http', url: SSE_URL, tools: ['*'] });
  });

  it('gives an entry without the type its agent expects the one another agent names', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await writeServers('amp', { docs: { url: SSE_URL } });

    await service.saveServer(await loadDocs());

    expect(await readDocs('amp')).toEqual({ type: 'sse', url: SSE_URL });
  });

  it('shares a server as HTTP when one agent states SSE and another HTTP for its URL', async () => {
    await writeServers('claude', { docs: { type: 'http', url: HTTP_URL } });
    await writeServers('qwen', { docs: { url: HTTP_URL } });

    await service.saveServer({ ...(await loadDocs()), providers: ['claude', 'qwen', 'copilot'] });

    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
    expect(await readDocs('qwen')).toEqual({ url: HTTP_URL });
    expect(await readDocs('copilot')).toEqual({ type: 'http', url: HTTP_URL, tools: ['*'] });
  });

  it('adds a removed server anew as HTTP though the remove failed for another agent', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await loadDocs();
    await fs.mkdir(path.join(home, '.cursor'));
    await fs.writeFile(path.join(home, ...FILES.cursor), '{"mcpServers": {');
    await expect(service.removeServer('docs')).rejects.toThrow(/cursor/);

    const save = service.saveServer({
      name: 'docs',
      transport: 'http',
      url: HTTP_URL,
      providers: ['claude'],
    });

    await expect(save).rejects.toThrow(/cursor/);
    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
  });

  it('goes by a type that was changed in the file since the load', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    const docs = await loadDocs();
    await writeServers('claude', { docs: { type: 'http', url: SSE_URL } });

    await service.saveServer({ ...docs, providers: ['claude', 'copilot'] });

    expect(await readDocs('copilot')).toEqual({ type: 'http', url: SSE_URL, tools: ['*'] });
  });

  it('goes by a changed type too after a save that failed only for an unselected agent', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    const docs = await loadDocs();
    await fs.mkdir(path.join(home, '.cursor'));
    await fs.writeFile(path.join(home, ...FILES.cursor), '{"mcpServers": {');
    await expect(service.saveServer(docs)).rejects.toThrow(/cursor/);
    await writeServers('claude', { docs: { type: 'http', url: SSE_URL } });

    const save = service.saveServer({ ...docs, providers: ['claude', 'copilot'] });

    await expect(save).rejects.toThrow(/cursor/);
    expect(await readDocs('copilot')).toEqual({ type: 'http', url: SSE_URL, tools: ['*'] });
  });

  it('keeps it when the servers are loaded again between a failed move and its retry', async () => {
    const copilotJson = path.join(home, ...FILES.copilot);
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await fs.mkdir(path.dirname(copilotJson));
    await fs.writeFile(copilotJson, '{"mcpServers": {');
    const moved = { ...(await loadDocs()), providers: ['copilot'] };
    await expect(service.saveServer(moved)).rejects.toThrow(/copilot/);
    await fs.writeFile(copilotJson, '{"mcpServers": {}}');
    await service.loadAll();

    await service.saveServer(moved);

    expect(await readDocs('copilot')).toEqual({ type: 'sse', url: SSE_URL, tools: ['*'] });
  });

  it('knows an SSE entry of a broken config from before a load that could not read it', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });
    await writeServers('cursor', { docs: { url: SSE_URL } });
    await loadDocs();
    await fs.writeFile(path.join(home, '.claude.json'), '{"mcpServers": {');
    const docs = await loadDocs();

    const save = service.saveServer({ ...docs, providers: ['cursor', 'gemini'] });

    await expect(save).rejects.toThrow(/gemini: .*claude/);
    await expect(fs.stat(path.join(home, '.gemini'))).rejects.toThrow('ENOENT');
  });

  it('does not wait for a broken config whose entry is for another URL than the saved one', async () => {
    await writeServers('claude', { docs: { type: 'http', url: HTTP_URL } });
    await writeServers('qwen', { docs: { url: SSE_URL } });
    const docs = await loadDocs();
    await fs.writeFile(path.join(home, ...FILES.qwen), '{"mcpServers": {');

    const save = service.saveServer({ ...docs, providers: ['claude', 'copilot', 'qwen'] });

    await expect(save).rejects.toThrow(/qwen/);
    expect(await readDocs('copilot')).toEqual({ type: 'http', url: HTTP_URL, tools: ['*'] });
  });

  it('writes a server no agent holds yet as HTTP', async () => {
    await service.saveServer({
      name: 'docs',
      transport: 'http',
      url: HTTP_URL,
      providers: ['claude'],
    });

    expect(await readDocs('claude')).toEqual({ type: 'http', url: HTTP_URL });
  });

  it('keeps it when it moves to another agent', async () => {
    await writeServers('claude', { docs: { type: 'sse', url: SSE_URL } });

    await service.saveServer({ ...(await loadDocs()), providers: ['gemini'] }, ['claude']);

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
    expect([...docs.providers].sort()).toEqual(['claude', 'codex']);

    await service.saveServer(docs);

    expect(await readDocs('claude')).toEqual({ type: 'sse', url: SSE_URL });
    expect(await fs.readFile(codexToml, 'utf-8')).toBe(original);
  });

  // `keepUnmodelledFields` keeps an agent's own fields, and Cursor's written entry has no `type`.
  it("does not keep Cursor's sse type for a URL Claude states as HTTP", async () => {
    await writeServers('claude', { docs: { type: 'http', url: HTTP_URL } });
    await writeServers('cursor', { docs: { type: 'sse', url: SSE_URL, disabled: true } });

    await service.saveServer({ ...(await loadDocs()), url: HTTP_URL });

    expect(await readDocs('cursor')).toEqual({ url: HTTP_URL, headers: {}, disabled: true });
  });
});
