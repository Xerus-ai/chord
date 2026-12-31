import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAgentMcpMeta, getAllMcpAgentIds } from './config-paths';

const HOME = '/home/testuser';

describe('getAgentMcpMeta', () => {
  it('returns correct meta for claude', () => {
    const meta = getAgentMcpMeta('claude', HOME);
    expect(meta).toBeDefined();
    expect(meta!.configPath).toBe(join('/home/testuser', '.claude.json'));
    expect(meta!.serversPath).toEqual(['mcpServers']);
    expect(meta!.adapter).toBe('passthrough');
    expect(meta!.isToml).toBe(false);
  });

  it('returns correct meta for cursor', () => {
    const meta = getAgentMcpMeta('cursor', HOME);
    expect(meta).toBeDefined();
    expect(meta!.configPath).toBe(join('/home/testuser', '.cursor', 'mcp.json'));
    expect(meta!.adapter).toBe('cursor');
  });

  it('returns correct meta for codex (toml)', () => {
    const meta = getAgentMcpMeta('codex', HOME);
    expect(meta).toBeDefined();
    expect(meta!.configPath).toContain('config.toml');
    expect(meta!.isToml).toBe(true);
    expect(meta!.adapter).toBe('codex');
  });

  it('returns correct meta for amp', () => {
    const meta = getAgentMcpMeta('amp', HOME);
    expect(meta).toBeDefined();
    expect(meta!.configPath).toBe(join('/home/testuser', '.config', 'amp', 'settings.json'));
    expect(meta!.adapter).toBe('passthrough');
  });

  it('returns correct meta for qwen', () => {
    const meta = getAgentMcpMeta('qwen', HOME);
    expect(meta).toBeDefined();
    expect(meta!.configPath).toBe(join('/home/testuser', '.qwen', 'settings.json'));
    expect(meta!.serversPath).toEqual(['mcpServers']);
    expect(meta!.adapter).toBe('qwen');
  });

  it('returns correct meta for opencode', () => {
    const meta = getAgentMcpMeta('opencode', HOME);
    expect(meta).toBeDefined();
    expect(meta!.configPath).toContain('opencode');
    expect(meta!.adapter).toBe('opencode');
  });

  it('returns correct meta for copilot', () => {
    const meta = getAgentMcpMeta('copilot', HOME);
    expect(meta).toBeDefined();
    expect(meta!.configPath).toBe(join('/home/testuser', '.copilot', 'mcp-config.json'));
    expect(meta!.adapter).toBe('copilot');
  });

  it('returns correct meta for droid (passthrough)', () => {
    const meta = getAgentMcpMeta('droid', HOME);
    expect(meta).toBeDefined();
    expect(meta!.adapter).toBe('passthrough');
  });

  it('returns undefined for unknown agent', () => {
    const meta = getAgentMcpMeta('unknown-agent', HOME);
    expect(meta).toBeUndefined();
  });

  it('getAllMcpAgentIds returns all supported agents', () => {
    const ids = getAllMcpAgentIds();
    expect(ids).toContain('claude');
    expect(ids).toContain('cursor');
    expect(ids).toContain('codex');
    expect(ids).toContain('amp');
    expect(ids).toContain('qwen');
    // Retired: Chord leaves the user's ~/.gemini/settings.json alone.
    expect(ids).not.toContain('gemini');
    expect(ids).toContain('opencode');
    expect(ids).toContain('copilot');
    expect(ids).toContain('droid');
    expect(ids.length).toBe(8);
  });
});
