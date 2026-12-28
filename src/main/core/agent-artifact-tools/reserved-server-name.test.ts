import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpService } from '@main/core/mcp/services/McpService';
import { CHORD_MCP_SERVER_NAME } from './chord-server-name';

describe('the reserved chord MCP server name', () => {
  // A temp home, so a regression writes there and never into the user's agent configs.
  let home: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chord-reserved-name-'));
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it('is rejected for a user server before any agent config is touched', async () => {
    const service = new McpService(home);
    await expect(
      service.saveServer({
        name: CHORD_MCP_SERVER_NAME,
        transport: 'stdio',
        command: 'node',
        args: [],
        providers: ['claude'],
      })
    ).rejects.toThrow(/reserved/);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it('is matched without regard to case', async () => {
    const service = new McpService(home);
    await expect(
      service.saveServer({
        name: 'Chord',
        transport: 'stdio',
        command: 'node',
        args: [],
        providers: ['claude'],
      })
    ).rejects.toThrow(/reserved/);
    expect(await fs.readdir(home)).toEqual([]);
  });
});
