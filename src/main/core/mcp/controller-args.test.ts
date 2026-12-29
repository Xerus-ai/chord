import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRPCController, registerRPCRouter } from '@shared/ipc/rpc';
import type { McpServer } from '@shared/mcp/types';
import { mcpArgSchemas } from './controller-args';
import { McpService } from './services/McpService';

/**
 * Saving a server over the registration main uses, into a home of its own. The
 * bugs this catches: a malformed server reaching the agents' config files, and
 * a server the app loaded being refused when it is saved again.
 */
let home: string;
let service: McpService;
let save: (server: unknown) => Promise<unknown>;

const claudeJson = () => path.join(home, '.claude.json');

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-args-'));
  service = new McpService(home);
  type Listener = Parameters<IpcMain['handle']>[1];
  const listeners = new Map<string, Listener>();
  registerRPCRouter(
    {
      mcp: createRPCController(
        { saveServer: (server: McpServer) => service.saveServer(server) },
        { saveServer: mcpArgSchemas.saveServer }
      ),
    },
    { handle: (channel, listener) => void listeners.set(channel, listener) },
    () => {}
  );
  save = async (server) =>
    listeners.get('mcp.saveServer')!({} as IpcMainInvokeEvent, structuredClone(server));
});

afterEach(() => fs.rm(home, { recursive: true, force: true }));

describe('mcp.saveServer', () => {
  it.each([
    ['a transport there is none of', { transport: 'pipe' }, '0.transport'],
    ['agents that are no list', { providers: 'claude' }, '0.providers'],
    ['an env value that is an object', { env: { KEY: {} } }, '0.env.KEY'],
    ['a field a server does not have', { cwd: '/' }, 'cwd'],
  ])('refuses %s and writes no config', async (_what, wrong, named) => {
    const server = { name: 'docs', transport: 'stdio', command: 'npx', providers: ['claude'] };
    await expect(save({ ...server, ...wrong })).rejects.toThrow(named);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it('saves again every server it loaded, hand-written numbers included', async () => {
    const mcpServers = {
      local: { command: 'npx', args: ['-y', 'local'], env: { PORT: 3000 } },
      hosted: { type: 'http', url: 'https://example.com', headers: { 'X-Version': 2 } },
    };
    await fs.writeFile(claudeJson(), JSON.stringify({ mcpServers }));

    for (const server of (await service.loadAll()).installed) await save(server);

    expect(JSON.parse(await fs.readFile(claudeJson(), 'utf-8'))).toEqual({
      mcpServers: {
        local: { ...mcpServers.local, env: { PORT: '3000' } },
        hosted: { ...mcpServers.hosted, headers: { 'X-Version': '2' } },
      },
    });
  });
});
