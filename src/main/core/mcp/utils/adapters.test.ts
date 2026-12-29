import { describe, expect, it } from 'vitest';
import type { ServerMap } from '@shared/mcp/types';
import { adaptForward, adaptReverse, entryTransport } from './adapters';

describe('adaptForward (canonical → agent)', () => {
  const stdioServer = { command: 'npx', args: ['-y', 'foo'] };
  const httpServer = { type: 'http', url: 'https://example.com/mcp', headers: { 'X-Key': 'abc' } };

  describe('passthrough', () => {
    it('returns servers unchanged', () => {
      const servers: ServerMap = { s1: stdioServer, s2: httpServer };
      expect(adaptForward('passthrough', servers)).toEqual(servers);
    });
  });

  describe('gemini', () => {
    it('renames url to httpUrl and adds Accept header for HTTP servers', () => {
      const result = adaptForward('gemini', { s1: httpServer });
      expect(result.s1).toEqual({
        httpUrl: 'https://example.com/mcp',
        headers: { 'X-Key': 'abc', Accept: 'application/json, text/event-stream' },
      });
    });

    it('leaves stdio servers unchanged', () => {
      const result = adaptForward('gemini', { s1: stdioServer });
      expect(result.s1).toEqual(stdioServer);
    });

    it('does not overwrite existing Accept header', () => {
      const server = { type: 'http', url: 'https://x.com', headers: { Accept: 'custom' } };
      const result = adaptForward('gemini', { s1: server });
      expect(result.s1).toMatchObject({ headers: { Accept: 'custom' } });
    });
  });

  describe('cursor', () => {
    it('keeps only url and headers for HTTP servers', () => {
      const result = adaptForward('cursor', { s1: httpServer });
      expect(result.s1).toEqual({ url: 'https://example.com/mcp', headers: { 'X-Key': 'abc' } });
      expect(result.s1).not.toHaveProperty('type');
    });

    it('leaves stdio servers unchanged', () => {
      const result = adaptForward('cursor', { s1: stdioServer });
      expect(result.s1).toEqual(stdioServer);
    });
  });

  describe('codex', () => {
    it('drops HTTP servers', () => {
      const result = adaptForward('codex', { s1: stdioServer, s2: httpServer });
      expect(result.s1).toEqual(stdioServer);
      expect(result.s2).toBeUndefined();
    });
  });

  describe('opencode', () => {
    it('transforms HTTP to remote type with Accept and enabled', () => {
      const result = adaptForward('opencode', { s1: httpServer });
      expect(result.s1).toEqual({
        type: 'remote',
        url: 'https://example.com/mcp',
        headers: { 'X-Key': 'abc', Accept: 'application/json, text/event-stream' },
        enabled: true,
      });
    });

    it('transforms stdio to local type with command array and enabled', () => {
      const result = adaptForward('opencode', { s1: stdioServer });
      expect(result.s1).toEqual({
        type: 'local',
        command: ['npx', '-y', 'foo'],
        enabled: true,
      });
    });

    it("writes a local server's variables under OpenCode's own key, environment", () => {
      const result = adaptForward('opencode', { s1: { ...stdioServer, env: { TOKEN: 't' } } });
      expect(result.s1).toEqual({
        type: 'local',
        command: ['npx', '-y', 'foo'],
        environment: { TOKEN: 't' },
        enabled: true,
      });
    });
  });

  describe('copilot', () => {
    it('adds tools: ["*"] if missing', () => {
      const result = adaptForward('copilot', { s1: stdioServer });
      expect(result.s1).toHaveProperty('tools', ['*']);
    });

    it('preserves existing tools', () => {
      const server = { ...stdioServer, tools: ['read'] };
      const result = adaptForward('copilot', { s1: server });
      expect(result.s1).toHaveProperty('tools', ['read']);
    });
  });
});

describe('SSE servers', () => {
  const headers = { 'X-Key': 'abc' };
  const sse = { type: 'sse', url: 'https://example.com/sse', headers };

  it.each([
    ['passthrough', sse],
    ['gemini', { url: sse.url, headers }],
    ['cursor', sse],
    ['copilot', { ...sse, tools: ['*'] }],
  ] as const)('%s states SSE in its own form and reads it back', (adapter, entry) => {
    expect(adaptForward(adapter, { s1: sse }).s1).toEqual(entry);
    expect(adaptReverse(adapter, { s1: entry }).s1).toEqual(sse);
  });

  it('gemini keeps the env and adds no headers of its own', () => {
    const { type, url } = sse;
    const env = { KEY: 'k' };
    expect(adaptForward('gemini', { s1: { type, url, env } }).s1).toEqual({ url, env });
  });

  it('gemini reads a url with a stated type, or a command, as what it says', () => {
    const http = { type: 'http', url: sse.url };
    const local = { command: 'npx', url: sse.url };
    expect(adaptReverse('gemini', { http, local })).toEqual({ http, local });
  });

  it('gemini leaves a stdio type and a websocket entry alone', () => {
    const local = { type: 'stdio', command: 'npx' };
    const ws = { tcp: 'ws://example.com' };
    expect(adaptForward('gemini', { local })).toEqual({ local });
    expect(adaptReverse('gemini', { ws })).toEqual({ ws });
  });

  const { url } = sse;
  it.each([
    ['claude', 'passthrough', { type: 'sse', url }, { transport: 'sse', stated: true }],
    ['claude', 'passthrough', { type: 'http', url }, { transport: 'http', stated: true }],
    [
      'claude',
      'passthrough',
      { type: 'streamable-http', url },
      { transport: 'http', stated: true },
    ],
    ['claude', 'passthrough', { url }, { transport: 'http', stated: false }],
    ['cursor', 'cursor', { url }, { transport: 'http', stated: false }],
    ['opencode', 'opencode', { type: 'remote', url }, { transport: 'http', stated: false }],
    ['gemini', 'gemini', { httpUrl: url }, { transport: 'http', stated: true }],
    ['gemini', 'gemini', { url }, { transport: 'sse', stated: false }],
    ['qwen', 'gemini', { url }, { transport: 'sse', stated: true }],
  ] as const)('entryTransport of a %s (%s) entry %o is %o', (agentId, adapter, entry, expected) => {
    expect(entryTransport({ agentId, adapter }, entry)).toEqual(expected);
  });

  it('opencode writes a remote server, which has no transport of its own', () => {
    expect(adaptForward('opencode', { s1: sse }).s1).toEqual({
      type: 'remote',
      url: sse.url,
      headers: { ...headers, Accept: 'application/json, text/event-stream' },
      enabled: true,
    });
  });

  it('codex holds none', () => {
    expect(adaptForward('codex', { s1: sse })).toEqual({});
  });
});

describe('adaptReverse (agent → canonical)', () => {
  describe('passthrough', () => {
    it('returns servers unchanged', () => {
      const servers: ServerMap = { s1: { command: 'npx', args: ['-y', 'foo'] } };
      expect(adaptReverse('passthrough', servers)).toEqual(servers);
    });
  });

  describe('gemini', () => {
    it('renames httpUrl back to url and adds type: http', () => {
      const servers: ServerMap = {
        s1: {
          httpUrl: 'https://example.com',
          headers: { Accept: 'application/json, text/event-stream' },
        },
      };
      const result = adaptReverse('gemini', servers);
      expect(result.s1).toMatchObject({ type: 'http', url: 'https://example.com' });
      expect(result.s1).not.toHaveProperty('httpUrl');
    });

    it('strips injected Accept header during reverse', () => {
      const servers: ServerMap = {
        s1: {
          httpUrl: 'https://example.com',
          headers: { Accept: 'application/json, text/event-stream', 'X-Key': 'abc' },
        },
      };
      const result = adaptReverse('gemini', servers);
      expect(result.s1).toHaveProperty('headers', { 'X-Key': 'abc' });
    });

    it('removes headers entirely when only injected Accept remains', () => {
      const servers: ServerMap = {
        s1: {
          httpUrl: 'https://example.com',
          headers: { Accept: 'application/json, text/event-stream' },
        },
      };
      const result = adaptReverse('gemini', servers);
      expect(result.s1).not.toHaveProperty('headers');
    });

    it('preserves custom Accept header', () => {
      const servers: ServerMap = {
        s1: {
          httpUrl: 'https://example.com',
          headers: { Accept: 'text/html' },
        },
      };
      const result = adaptReverse('gemini', servers);
      expect(result.s1).toHaveProperty('headers', { Accept: 'text/html' });
    });
  });

  describe('cursor', () => {
    it('adds type: http when url is present and no command', () => {
      const servers: ServerMap = { s1: { url: 'https://example.com', headers: {} } };
      const result = adaptReverse('cursor', servers);
      expect(result.s1).toHaveProperty('type', 'http');
    });

    it('leaves stdio servers unchanged', () => {
      const servers: ServerMap = { s1: { command: 'npx', args: ['foo'] } };
      const result = adaptReverse('cursor', servers);
      expect(result.s1).toEqual({ command: 'npx', args: ['foo'] });
    });
  });

  describe('codex', () => {
    it('returns servers as-is (all are stdio)', () => {
      const servers: ServerMap = { s1: { command: 'npx', args: ['foo'] } };
      expect(adaptReverse('codex', servers)).toEqual(servers);
    });
  });

  describe('opencode', () => {
    it('converts remote type back to http canonical', () => {
      const servers: ServerMap = {
        s1: { type: 'remote', url: 'https://example.com', headers: {}, enabled: true },
      };
      const result = adaptReverse('opencode', servers);
      expect(result.s1).toMatchObject({ type: 'http', url: 'https://example.com' });
      expect(result.s1).not.toHaveProperty('enabled');
    });

    it('strips injected Accept header during reverse', () => {
      const servers: ServerMap = {
        s1: {
          type: 'remote',
          url: 'https://example.com',
          headers: { Accept: 'application/json, text/event-stream', 'X-Key': 'abc' },
          enabled: true,
        },
      };
      const result = adaptReverse('opencode', servers);
      expect(result.s1).toHaveProperty('headers', { 'X-Key': 'abc' });
    });

    it('converts local type back to stdio canonical', () => {
      const servers: ServerMap = {
        s1: { type: 'local', command: ['npx', '-y', 'foo'], enabled: true },
      };
      const result = adaptReverse('opencode', servers);
      expect(result.s1).toMatchObject({ command: 'npx', args: ['-y', 'foo'] });
      expect(result.s1).not.toHaveProperty('type');
    });

    it('reads environment, and it wins over an env of the same name', () => {
      const local = { type: 'local', command: ['npx'], enabled: true };
      const result = adaptReverse('opencode', {
        own: { ...local, environment: { TOKEN: 't' } },
        both: { ...local, env: { TOKEN: 'old', KEPT: 'k' }, environment: { TOKEN: 'new' } },
      });
      expect(result.own).toEqual({ command: 'npx', env: { TOKEN: 't' } });
      expect(result.both).toEqual({ command: 'npx', env: { TOKEN: 'new', KEPT: 'k' } });
    });

    it('gives no env to a local server without variables or with a malformed value', () => {
      const local = { type: 'local', command: ['npx'], enabled: true };
      const result = adaptReverse('opencode', {
        none: local,
        malformed: { ...local, env: null, environment: 'TOKEN=t' },
      });
      expect(result.none).toEqual({ command: 'npx' });
      expect(result.malformed).toEqual({ command: 'npx' });
    });
  });

  describe('copilot', () => {
    it('strips tools: ["*"]', () => {
      const servers: ServerMap = { s1: { command: 'npx', args: ['foo'], tools: ['*'] } };
      const result = adaptReverse('copilot', servers);
      expect(result.s1).not.toHaveProperty('tools');
    });

    it('preserves non-wildcard tools', () => {
      const servers: ServerMap = { s1: { command: 'npx', args: ['foo'], tools: ['read'] } };
      const result = adaptReverse('copilot', servers);
      expect(result.s1).toHaveProperty('tools', ['read']);
    });
  });
});
