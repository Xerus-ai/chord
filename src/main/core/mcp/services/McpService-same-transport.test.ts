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

describe('McpService.saveServer when the transport stays', () => {
  it('keeps the approvals the user gave a Codex server', async () => {
    const file = path.join(home, '.codex', 'config.toml');
    const own = {
      default_tools_approval_mode: 'approve',
      tools: { remove: { approval_mode: 'approve' } },
    };
    await write(file, toml.stringify({ mcp_servers: { docs: { command: 'npx', ...own } } }));

    await service.saveServer({
      name: 'docs',
      transport: 'stdio',
      command: 'npx',
      args: ['new'],
      providers: ['codex'],
    });

    expect(toml.parse(await fs.readFile(file, 'utf-8'))).toEqual({
      mcp_servers: { docs: { command: 'npx', args: ['new'], ...own } },
    });
  });

  it.each([
    ['changed', { TOKEN: 'new' }, { environment: { TOKEN: 'new' } }],
    ['cleared', undefined, {}],
  ])(
    "writes an OpenCode server's variables as %s in the form, not as stored",
    async (_how, env, written) => {
      const file = path.join(home, '.config', 'opencode', 'opencode.json');
      const own = { type: 'local', command: ['npx'], enabled: false };
      await write(
        file,
        JSON.stringify({ mcp: { docs: { ...own, environment: { TOKEN: 'old', GONE: 'x' } } } })
      );
      const [loaded] = (await service.loadAll()).installed;

      await service.saveServer({ ...loaded, env });

      expect(JSON.parse(await fs.readFile(file, 'utf-8')).mcp).toEqual({
        docs: { ...own, ...written },
      });
    }
  );
});
