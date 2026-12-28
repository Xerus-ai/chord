import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A small real `codex app-server` stand-in for suites that need its requests
 * without a logged-in Codex: a `node` program speaking its newline JSON-RPC on
 * stdio. Every turn asks to approve a command, and like Codex it numbers its
 * requests from 0 in every process.
 */
export interface CodexTestServer {
  /** The executable to start in place of `codex`. */
  command: string;
  /** Where the server appends each answer it receives, one JSON value per line. */
  answersFile: string;
}

const MODEL = {
  id: 'test-model',
  model: 'test-model',
  displayName: 'Test model',
  description: '',
  hidden: false,
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
  defaultReasoningEffort: 'medium',
  serviceTiers: [],
  isDefault: true,
};

export function writeCodexTestServer(dir: string, name: string): CodexTestServer {
  const script = join(dir, `${name}.cjs`);
  const answersFile = join(dir, `${name}.answers.jsonl`);
  writeFileSync(answersFile, '');
  writeFileSync(
    script,
    [
      "const { appendFileSync } = require('node:fs');",
      "const { createInterface } = require('node:readline');",
      "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
      'let nextRequest = 0;',
      "const thread = { thread: { id: 'thread' }, approvalPolicy: 'on-request', sandbox: { type: 'readOnly' } };",
      'const results = {',
      '  initialize: {},',
      `  'model/list': { data: [${JSON.stringify(MODEL)}], nextCursor: null },`,
      "  'thread/start': thread,",
      "  'turn/start': { turn: { id: 'turn' } },",
      '};',
      "createInterface({ input: process.stdin }).on('line', (line) => {",
      '  const { id, method, result } = JSON.parse(line);',
      '  if (method === undefined) {',
      `    appendFileSync(${JSON.stringify(answersFile)}, JSON.stringify(result) + '\\n');`,
      '    return;',
      '  }',
      '  if (id === undefined) return;',
      '  send({ id, result: results[method] });',
      "  if (method !== 'turn/start') return;",
      "  send({ id: nextRequest++, method: 'item/commandExecution/requestApproval', params: {",
      "    itemId: 'item', command: 'rm -rf build', availableDecisions: ['accept', 'acceptForSession', 'decline'] } });",
      "}).on('close', () => process.exit(0));",
    ].join('\n')
  );
  const windows = process.platform === 'win32';
  const command = join(dir, windows ? `${name}.cmd` : name);
  writeFileSync(
    command,
    windows
      ? `@"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`
  );
  if (!windows) chmodSync(command, 0o755);
  return { command, answersFile };
}

export function readCodexTestAnswers(server: CodexTestServer): unknown[] {
  return readFileSync(server.answersFile, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}
