import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as toml from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpService } from './McpService';

let home: string;
let service: McpService;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-home-'));
  service = new McpService(home);
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

// Losing one of these widens what the agent may do with the server, and nothing says so.
describe('McpService.saveServer when the transport changes', () => {
  it("keeps a Codex server's limits, approvals and timeouts", async () => {
    const file = path.join(home, '.codex', 'config.toml');
    const own = {
      required: false,
      startup_timeout_sec: 90,
      default_tools_approval_mode: 'prompt',
      enabled_tools: ['read', 'write'],
      disabled_tools: ['write'],
      omit_tools_from: ['subagents'],
      tools: { read: { approval_mode: 'prompt' } },
    };
    const docs = { url: 'https://example.com', ...own };
    await write(file, toml.stringify({ mcp_servers: { docs } }));

    await service.saveServer({
      name: 'docs',
      transport: 'stdio',
      command: 'npx',
      providers: ['codex'],
    });

    expect(toml.parse(await fs.readFile(file, 'utf-8'))).toEqual({
      mcp_servers: { docs: { command: 'npx', ...own } },
    });
  });

  // "approve" runs a tool without asking. It was given to the old server, as Qwen's trust is.
  it('does not hand the approvals given to a Codex server to the new one', async () => {
    const file = path.join(home, '.codex', 'config.toml');
    const docs = {
      url: 'https://example.com',
      default_tools_approval_mode: 'approve',
      tools: {
        remove: { approval_mode: 'approve' },
        read: { approval_mode: 'prompt' },
        search: { approval_mode: 'approve', output_token_limit: 500 },
      },
    };
    await write(file, toml.stringify({ mcp_servers: { docs } }));

    await service.saveServer({
      name: 'docs',
      transport: 'stdio',
      command: 'npx',
      providers: ['codex'],
    });

    expect(toml.parse(await fs.readFile(file, 'utf-8'))).toEqual({
      mcp_servers: {
        docs: {
          command: 'npx',
          tools: { read: { approval_mode: 'prompt' }, search: { output_token_limit: 500 } },
        },
      },
    });
  });

  it.each([
    ['copilot', '.copilot/mcp-config.json', { tools: ['read'], timeout: 9000 }],
    ['qwen', '.qwen/settings.json', { includeTools: ['read'], excludeTools: ['write'] }],
    ['droid', '.droid/settings.json', { disabledTools: ['write'], disabled: true }],
  ])("keeps the tool limits of %s's server", async (agentId, configFile, own) => {
    const file = path.join(home, configFile);
    const docs = { command: 'npx', cwd: '/repo', ...own };
    await write(file, JSON.stringify({ mcpServers: { docs } }));

    await service.saveServer({
      name: 'docs',
      transport: 'http',
      url: 'https://example.com',
      providers: [agentId],
    });

    const saved = JSON.parse(await fs.readFile(file, 'utf-8')).mcpServers.docs;
    expect(saved).toMatchObject(own);
    expect(saved).not.toHaveProperty('command');
    expect(saved).not.toHaveProperty('cwd');
  });
});
