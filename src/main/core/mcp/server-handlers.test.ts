import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServer } from '@shared/mcp/types';
import { createMcpServerHandlers } from './server-handlers';
import { McpService } from './services/McpService';

/**
 * The handlers the MCP view calls, over a home of their own. The bugs this
 * catches: the deselected agents lost between the call and the service, and a
 * partly failed save that does not say which agents it did change.
 */
let home: string;
let handlers: ReturnType<typeof createMcpServerHandlers>;

const claudeJson = () => path.join(home, '.claude.json');
const cursorJson = () => path.join(home, '.cursor', 'mcp.json');
const docs = (providers: string[]): McpServer => ({
  name: 'docs',
  transport: 'stdio',
  command: 'npx',
  providers,
});

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-handlers-'));
  handlers = createMcpServerHandlers(new McpService(home));
});

afterEach(() => fs.rm(home, { recursive: true, force: true }));

describe('saveServer', () => {
  it('removes the server from the deselected agent', async () => {
    await fs.writeFile(claudeJson(), JSON.stringify({ mcpServers: { docs: { command: 'npx' } } }));

    expect(await handlers.saveServer(docs(['cursor']), ['claude'])).toEqual({ success: true });

    expect(JSON.parse(await fs.readFile(claudeJson(), 'utf-8'))).toEqual({ mcpServers: {} });
  });

  it('names the agents a failed save changed, and no agent it left alone', async () => {
    await fs.writeFile(claudeJson(), '{ broken');

    const result = await handlers.saveServer(docs(['claude', 'cursor']), []);

    expect(result).toMatchObject({ success: false, updated: ['cursor'] });
    expect(result.error).toContain(claudeJson());
    expect(JSON.parse(await fs.readFile(cursorJson(), 'utf-8')).mcpServers).toHaveProperty('docs');
  });
});
