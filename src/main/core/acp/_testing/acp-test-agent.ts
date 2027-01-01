import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A small real ACP agent for the suites that start and stop one: a `node`
 * script speaking newline JSON-RPC on stdio. Like opencode, it starts a helper
 * process in its folder that does not hold its stdio, and when its input
 * closes it ends that helper, then itself. It records both pids outside the
 * folder, so a suite can check they are gone, and every message it receives,
 * so a suite can check what reached it. What a turn does is the prompt's
 * choice (`ACP_TEST_PROMPTS`).
 *
 * Lives under `_testing/` because vitest excludes `**\/_*\/**` from its test
 * globs, so the file is a helper and never a suite.
 */
export interface AcpTestAgent {
  /** The script to run with `process.execPath`. */
  script: string;
  /** Where the agent writes `{ agent, helper }` pids once it is up. */
  pidFile: string;
  /** Where the agent appends each JSON-RPC message it receives, one per line. */
  logFile: string;
  /** While this file exists, the agent leaves `session/new` unanswered: a launch that hangs. */
  holdFile: string;
}

/** Prompts the agent acts on by name; any other prompt is answered with a text chunk. */
export const ACP_TEST_PROMPTS = {
  /** Asks to run a command; the turn ends once the request is answered. */
  askPermission: 'ask permission',
  /** Asks to run a command, then withdraws the request itself and ends the turn. */
  withdrawPermission: 'withdraw permission',
  /** Runs until `session/cancel` arrives. */
  runUntilCancelled: 'run until cancelled',
  /** Starts answering, then the turn fails with a JSON-RPC error. */
  fail: 'fail',
  /** Ends the turn, then never reads its input again. */
  stopReading: 'stop reading',
  /** Runs until `session/cancel` arrives, and stays when its input closes: only a kill ends it. */
  outliveClose: 'outlive close',
  /** Exits with code 1 in the middle of the turn. */
  crash: 'crash',
} as const;

export const ACP_TEST_PERMISSION = {
  title: 'Remove a folder',
  command: 'rm -rf build',
  allowOnce: 'yes',
  allowAlways: 'yes-always',
  reject: 'no',
} as const;

export interface AcpTestAgentMessage {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

export const ACP_TEST_AGENT_SESSION_ID = 'agent-session-1';

const PERMISSION_PARAMS = {
  sessionId: ACP_TEST_AGENT_SESSION_ID,
  toolCall: {
    toolCallId: 'call-1',
    title: ACP_TEST_PERMISSION.title,
    kind: 'execute',
    rawInput: { command: ACP_TEST_PERMISSION.command },
  },
  options: [
    { optionId: ACP_TEST_PERMISSION.allowAlways, name: 'Always', kind: 'allow_always' },
    { optionId: ACP_TEST_PERMISSION.allowOnce, name: 'Yes', kind: 'allow_once' },
    { optionId: ACP_TEST_PERMISSION.reject, name: 'No', kind: 'reject_once' },
  ],
};

/** The request the agent answers with a JSON-RPC error instead of a result; null answers all. */
export type AcpTestAgentFailure = 'initialize' | 'session/new' | 'session/set_config_option' | null;

/** The session's model select, as `session/new` reports it: `model-a` current, `model-b` offered. */
export const ACP_TEST_AGENT_MODELS = { current: 'model-a', other: 'model-b' } as const;

/** The levels `model-b` runs at; `model-a` has none. */
export const ACP_TEST_AGENT_EFFORTS = { current: 'low', other: 'high' } as const;

export const ACP_TEST_AGENT_MODES = { current: 'build', plan: 'plan' } as const;

const MODEL_OPTION = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: ACP_TEST_AGENT_MODELS.current as string,
  options: [
    { value: ACP_TEST_AGENT_MODELS.current, name: 'Model A' },
    { value: ACP_TEST_AGENT_MODELS.other, name: 'Model B' },
  ],
};

const EFFORT_OPTION = {
  id: 'effort',
  name: 'Effort',
  category: 'thought_level',
  type: 'select',
  currentValue: ACP_TEST_AGENT_EFFORTS.current as string,
  options: [
    { value: ACP_TEST_AGENT_EFFORTS.current, name: 'Low' },
    { value: ACP_TEST_AGENT_EFFORTS.other, name: 'High' },
  ],
};

const MODE_OPTION = {
  id: 'mode',
  name: 'Mode',
  category: 'mode',
  type: 'select',
  currentValue: ACP_TEST_AGENT_MODES.current as string,
  options: [
    { value: ACP_TEST_AGENT_MODES.current, name: 'Build' },
    { value: ACP_TEST_AGENT_MODES.plan, name: 'Plan' },
  ],
};

export function writeAcpTestAgent(
  dir: string,
  name: string,
  failOn: AcpTestAgentFailure
): AcpTestAgent {
  const script = join(dir, `${name}.cjs`);
  const pidFile = join(dir, `${name}.pids.json`);
  const logFile = join(dir, `${name}.received.jsonl`);
  const holdFile = join(dir, `${name}.hold`);
  writeFileSync(
    script,
    [
      "const { spawn } = require('node:child_process');",
      "const { appendFileSync, existsSync, writeFileSync } = require('node:fs');",
      "const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      `writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ agent: process.pid, helper: helper.pid }));`,
      `const failOn = ${JSON.stringify(failOn)};`,
      `const controls = ${JSON.stringify({ model: MODEL_OPTION, effort: EFFORT_OPTION, mode: MODE_OPTION })};`,
      // Like a real agent, it reports effort levels for the running model alone.
      'const configOptions = () => [controls.model, controls.mode].concat(',
      `  controls.model.currentValue === ${JSON.stringify(ACP_TEST_AGENT_MODELS.other)} ? [controls.effort] : []);`,
      'const results = {',
      '  initialize: () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } }),',
      `  'session/new': () => ({ sessionId: ${JSON.stringify(ACP_TEST_AGENT_SESSION_ID)}, configOptions: configOptions() }),`,
      "  'session/resume': () => ({ configOptions: configOptions() }),",
      "  'session/set_config_option': ({ configId, value }) => {",
      '    if (configId) controls[configId].currentValue = value;',
      '    return { configOptions: configOptions() };',
      '  },',
      '};',
      `const prompts = ${JSON.stringify(ACP_TEST_PROMPTS)};`,
      `const permissionParams = ${JSON.stringify(PERMISSION_PARAMS)};`,
      "const send = (body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\\n');",
      'const say = (text) => send({ method: "session/update", params: { sessionId: permissionParams.sessionId,',
      '  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });',
      'const endTurn = (id, stopReason) => send({ id, result: { stopReason } });',
      'let permissions = 0;',
      'let askingTurn = null;',
      'let runningTurn = null;',
      'let outlivesClose = false;',
      'const prompt = (id, text) => {',
      '  if (text === prompts.fail) {',
      "    say('starting');",
      "    send({ id, error: { code: -32603, message: 'test agent failed the turn' } });",
      '  } else if (text === prompts.crash) {',
      '    helper.kill();',
      "    say('about to crash');",
      '    setTimeout(() => process.exit(1), 50);',
      '  } else if (text === prompts.stopReading) {',
      '    helper.kill();',
      "    endTurn(id, 'end_turn');",
      '    setTimeout(() => { while (true) {} }, 20);',
      '  } else if (text === prompts.runUntilCancelled || text === prompts.outliveClose) {',
      '    outlivesClose = text === prompts.outliveClose;',
      "    say('working');",
      '    runningTurn = id;',
      '  } else if (text === prompts.askPermission) {',
      '    askingTurn = id;',
      "    send({ id: `permission-${++permissions}`, method: 'session/request_permission', params: permissionParams });",
      '  } else if (text === prompts.withdrawPermission) {',
      '    const requestId = `permission-${++permissions}`;',
      "    send({ id: requestId, method: 'session/request_permission', params: permissionParams });",
      "    send({ method: '$/cancel_request', params: { requestId } });",
      '    runningTurn = id;',
      '  } else {',
      '    say(`answer to ${text}`);',
      "    endTurn(id, 'end_turn');",
      '  }',
      '};',
      'const whenReleased = (reply) => {',
      `  if (existsSync(${JSON.stringify(holdFile)})) setTimeout(whenReleased, 20, reply);`,
      '  else reply();',
      '};',
      'const answer = (message) => {',
      `  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(message) + '\\n');`,
      '  if (message.method === undefined) {',
      "    if (askingTurn !== null) endTurn(askingTurn, 'end_turn');",
      '    askingTurn = null;',
      "  } else if (message.method === 'session/cancel') {",
      "    if (runningTurn !== null) endTurn(runningTurn, 'cancelled');",
      '    runningTurn = null;',
      '  } else if (message.method === failOn) {',
      '    send({ id: message.id, error: { code: -32603, message: `test agent refused ${message.method}` } });',
      "  } else if (message.method === 'session/prompt') {",
      '    prompt(message.id, message.params.prompt[0].text);',
      "  } else if (message.method === 'session/new') {",
      '    whenReleased(() => send({ id: message.id, result: results[message.method](message.params) }));',
      '  } else {',
      '    send({ id: message.id, result: results[message.method](message.params) });',
      '  }',
      '};',
      "let buffered = '';",
      "process.stdin.on('data', (chunk) => {",
      '  buffered += chunk;',
      "  const lines = buffered.split('\\n');",
      '  buffered = lines.pop();',
      '  for (const line of lines.filter(Boolean)) answer(JSON.parse(line));',
      '});',
      "process.stdin.on('end', () => { if (outlivesClose) return; helper.once('exit', () => process.exit(0)); helper.kill(); });",
    ].join('\n')
  );
  return { script, pidFile, logFile, holdFile };
}

/** What the agent has received so far, in order. */
export function readAcpTestAgentLog(agent: AcpTestAgent): AcpTestAgentMessage[] {
  return readFileSync(agent.logFile, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AcpTestAgentMessage);
}

export function readAcpTestAgentPids(agent: AcpTestAgent): { agent: number; helper: number } {
  return JSON.parse(readFileSync(agent.pidFile, 'utf-8')) as { agent: number; helper: number };
}

export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}
