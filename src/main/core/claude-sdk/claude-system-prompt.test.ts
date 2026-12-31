import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';

// The session's hooks reach the artifact tables, which open the database at import.
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { startClaudeSDKSession } = await import('./claude-sdk-session');

// Runs the Claude Code binary Chord ships against a local Messages API, and
// reads the system prompt off the request: what the model is told, whichever
// option or SDK default put it there.

const TEST_TIMEOUT_MS = 60_000;

/**
 * This process's PATH without the Windows folders. At startup claude.exe runs `tasklist | findstr` in
 * the session's folder to find open editors. The listing took 76 s on a busy laptop, outlives
 * claude.exe, and Windows deletes no folder a process sits in. No setting turns it off; not found, it
 * ends at once.
 */
function pathWithoutTasklist(): Record<string, string> {
  // Windows spells it `Path`; a second spelling beside it would leave which one counts to chance.
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const folders = (process.env[key] ?? '').split(delimiter);
  return { [key]: folders.filter((dir) => !/^[a-z]:\\windows(\\|$)/i.test(dir)).join(delimiter) };
}

interface MessagesRequest {
  system?: { text: string }[];
}

function replyOk(res: ServerResponse): void {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'claude-test',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
}

/** The instructions of a request: its longest system block (the others are one-line headers). */
function instructionsOf(request: MessagesRequest): string {
  const texts = (request.system ?? []).map((block) => block.text);
  return texts.reduce((longest, text) => (text.length > longest.length ? text : longest), '');
}

describe('the system prompt of a Claude chat session', () => {
  let server: Server;
  let root: string;
  let env: Record<string, string>;
  let requests: MessagesRequest[];

  beforeEach(async () => {
    requests = [];
    root = mkdtempSync(join(tmpdir(), 'chord-claude-prompt-'));
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (req.method !== 'POST' || !/^\/v1\/messages(\?|$)/.test(req.url ?? '')) {
          res.writeHead(404).end();
          return;
        }
        requests.push(JSON.parse(body) as MessagesRequest);
        replyOk(res);
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    env = {
      ...pathWithoutTasklist(),
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ANTHROPIC_API_KEY: 'test-key',
      CLAUDE_CONFIG_DIR: join(root, 'config'),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    removeDirSync(root);
  });

  /** One chat turn; resolves with its session id and the instructions it sent. */
  async function chatTurn(resume?: string): Promise<{ sessionId: string; instructions: string }> {
    requests = [];
    let sessionId = '';
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const turn = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    let exited!: () => void;
    const exit = new Promise<void>((resolve) => (exited = resolve));
    const handle = await startClaudeSDKSession({
      initialPrompt: 'say ok',
      cwd: root,
      workItemId: 'wi-prompt',
      fast: false,
      chordMcpServer: null,
      projectGate: {
        settingSources: ['user', 'project', 'local'],
        settings: {},
        dropsProjectGuidance: false,
      },
      sessionId: resume,
      isResuming: resume !== undefined,
      env,
      abortController: new AbortController(),
      onEvent: (event) => {
        if (event.type === 'turn_completed') finish();
        if (event.type === 'error') fail(new Error(event.message));
      },
      onSessionId: (id) => (sessionId = id),
      onPermissionMode: () => {},
      onExit: () => exited(),
    });
    try {
      await turn;
    } finally {
      await handle.close();
    }
    await exit;
    return { sessionId, instructions: instructionsOf(requests[0]) };
  }

  /** The instructions `claude` sends when it is run in a terminal, in the same folder. */
  async function terminalInstructions(): Promise<string> {
    requests = [];
    const binary = createRequire(import.meta.url).resolve(
      `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/${
        process.platform === 'win32' ? 'claude.exe' : 'claude'
      }`
    );
    const child = spawn(binary, ['-p', 'say ok'], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: 'ignore',
    });
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', resolve);
    });
    expect(code).toBe(0);
    return instructionsOf(requests[0]);
  }

  it(
    'is the one Claude Code sends in a terminal, for a new and a resumed session',
    async () => {
      const terminal = await terminalInstructions();
      const fresh = await chatTurn();
      expect(fresh.instructions).toBe(terminal);

      const resumed = await chatTurn(fresh.sessionId);
      expect(resumed.sessionId).toBe(fresh.sessionId);
      expect(resumed.instructions).toBe(terminal);
    },
    TEST_TIMEOUT_MS
  );
});
