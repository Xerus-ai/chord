import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A small real `codex app-server` stand-in for suites that need its requests
 * without a logged-in Codex: a `node` program speaking its newline JSON-RPC on
 * stdio. A turn asks to approve a command, unless its message is one of
 * `CODEX_TEST_PROMPTS`; like Codex it numbers its requests from 0 in every process.
 */
export interface CodexTestServer {
  /** The executable to start in place of `codex`. */
  command: string;
  /** Where the server appends each message a turn was started with, one JSON string per line. */
  promptsFile: string;
  /** Where the server appends each answer it receives, one JSON value per line. */
  answersFile: string;
}

/** Messages that make the test server's turn go a way of its own. */
export const CODEX_TEST_PROMPTS = {
  /** Says "working" and runs until interrupted. */
  runUntilInterrupted: 'run until interrupted',
  /** Says "about to crash", then the process dies in the turn. */
  crash: 'crash',
  /** Answers `turn/start` with a line that is not JSON. */
  breakProtocol: 'break the protocol',
  /** Says "answer" and completes the turn. */
  answer: 'answer',
} as const;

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
  const promptsFile = join(dir, `${name}.prompts.jsonl`);
  writeFileSync(answersFile, '');
  writeFileSync(promptsFile, '');
  writeFileSync(
    script,
    [
      "const { appendFileSync } = require('node:fs');",
      "const { createInterface } = require('node:readline');",
      "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
      `const PROMPTS = ${JSON.stringify(CODEX_TEST_PROMPTS)};`,
      'let nextRequest = 0;',
      'let turns = 0;',
      "const say = (delta) => send({ method: 'item/agentMessage/delta', params: { itemId: 'message-' + turns, delta } });",
      "const completeTurn = (status) => send({ method: 'turn/completed', params: { turn: { id: 'turn-' + turns, status } } });",
      "const thread = { thread: { id: 'thread' }, approvalPolicy: 'on-request', sandbox: { type: 'readOnly' } };",
      'const results = {',
      '  initialize: {},',
      `  'model/list': { data: [${JSON.stringify(MODEL)}], nextCursor: null },`,
      "  'thread/start': thread,",
      '};',
      "createInterface({ input: process.stdin }).on('line', (line) => {",
      '  const { id, method, params, result } = JSON.parse(line);',
      '  if (method === undefined) {',
      `    appendFileSync(${JSON.stringify(answersFile)}, JSON.stringify(result) + '\\n');`,
      '    return;',
      '  }',
      '  if (id === undefined) return;',
      "  if (method === 'turn/interrupt') {",
      '    // The turn ends before the interrupt is answered.',
      "    completeTurn('interrupted');",
      '    return send({ id, result: {} });',
      '  }',
      "  if (method !== 'turn/start') return send({ id, result: results[method] });",
      '  const text = params.input[0].text;',
      `  appendFileSync(${JSON.stringify(promptsFile)}, JSON.stringify(text) + '\\n');`,
      "  if (text === PROMPTS.breakProtocol) return process.stdout.write('not json\\n');",
      '  turns += 1;',
      "  send({ id, result: { turn: { id: 'turn-' + turns } } });",
      "  if (text === PROMPTS.runUntilInterrupted) return say('working');",
      '  if (text === PROMPTS.crash) {',
      "    say('about to crash');",
      '    // Time for what it said to be read before the exit is.',
      '    return setTimeout(() => process.exit(1), 100);',
      '  }',
      '  if (text === PROMPTS.answer) {',
      "    say('answer');",
      "    return completeTurn('completed');",
      '  }',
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
  return { command, promptsFile, answersFile };
}

function readJsonLines(file: string): unknown[] {
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

export function readCodexTestAnswers(server: CodexTestServer): unknown[] {
  return readJsonLines(server.answersFile);
}

export function readCodexTestPrompts(server: CodexTestServer): unknown[] {
  return readJsonLines(server.promptsFile);
}
