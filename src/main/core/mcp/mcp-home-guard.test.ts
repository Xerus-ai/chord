import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpService } from './services/McpService';
import { getAgentMcpMeta, getAllMcpAgentIds } from './utils/config-paths';

// 2026-11-03 (devstation-tv8n.7): a test that passed a temp home to a McpService whose
// constructor still defaulted to os.homedir() wrote into the developer's real ~/.claude.json.
// These guards keep every MCP code path and test on the home it is given.

const GUARD_FILE = fileURLToPath(import.meta.url);
const MCP_DIR = path.dirname(GUARD_FILE);
const SRC_MAIN = path.join(MCP_DIR, '..', '..');
// A call that resolves the user's home: os.homedir(), or the variables it reads.
const HOME_ACCESS = /\bhomedir\s*\(|process\.env\.(HOME|USERPROFILE)\b/;
const SINGLETON = /export const mcpService = new McpService\(\s*os\.homedir\(\)\s*\)/;

async function listTsFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true });
  return entries
    .filter((entry) => entry.endsWith('.ts'))
    .map((entry) => path.join(dir, entry))
    .filter((file) => file !== GUARD_FILE);
}

/** `file: line` for each code line (comments skipped) matching the pattern. */
async function findCodeLines(files: string[], root: string, pattern: RegExp): Promise<string[]> {
  const hits: string[] = [];
  for (const file of files) {
    for (const line of (await fs.readFile(file, 'utf-8')).split('\n')) {
      const code = line.trim();
      if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) continue;
      if (pattern.test(code)) {
        hits.push(`${path.relative(root, file).split(path.sep).join('/')}: ${code}`);
      }
    }
  }
  return hits;
}

describe('MCP home guard (static)', () => {
  it('resolves the home directory only in the production singleton', async () => {
    const hits = await findCodeLines(await listTsFiles(MCP_DIR), MCP_DIR, HOME_ACCESS);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/^services\/McpService\.ts: /);
    const service = await fs.readFile(path.join(MCP_DIR, 'services', 'McpService.ts'), 'utf-8');
    expect(service).toMatch(SINGLETON);
  });

  it('keeps every main-process test off the singleton that writes the real home', async () => {
    const tests = (await listTsFiles(SRC_MAIN)).filter((file) => file.endsWith('.test.ts'));
    expect(await findCodeLines(tests, SRC_MAIN, /\bmcpService\b/)).toEqual([]);
  });
});

describe('MCP home guard (runtime)', () => {
  let home: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-mcp-guard-'));
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it('resolves every agent config inside the given home', () => {
    for (const agentId of getAllMcpAgentIds()) {
      const configPath = getAgentMcpMeta(agentId, home)!.configPath;
      expect(path.relative(home, configPath).startsWith('..'), configPath).toBe(false);
    }
  });

  it('writes only the agent configs inside the given home when saving and removing', async () => {
    const service = new McpService(home);
    const agentIds = getAllMcpAgentIds();

    await service.saveServer({
      name: 'guard-server',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'guard-server'],
      providers: agentIds,
    });
    await service.removeServer('guard-server');

    const expected = agentIds
      .map((id) => path.relative(home, getAgentMcpMeta(id, home)!.configPath))
      .sort();
    const written: string[] = [];
    for (const entry of await fs.readdir(home, { recursive: true })) {
      if ((await fs.stat(path.join(home, entry))).isFile()) written.push(entry);
    }
    expect(written.sort()).toEqual(expected);
  });
});
