import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { AcpSDKClient } from './acp-sdk-client';

/**
 * Chord tells an ACP agent in `initialize` that it serves no files, so a file
 * request it gets anyway is answered as the protocol answers any method the
 * client does not have: an error, and nothing read or written. A real `node`
 * process that sends both requests before it answers `session/new`, and
 * records the replies.
 */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-acp-files-')));

afterAll(() => removeDirSync(root));

interface RecordedReply {
  id: string;
  result?: unknown;
  error?: { code: number };
}

function writeFileRequestingAgent(requests: { id: string; method: string; params: object }[]): {
  script: string;
  replies: string;
} {
  const script = join(root, 'file-agent.cjs');
  const replies = join(root, 'replies.json');
  writeFileSync(
    script,
    [
      "const { writeFileSync } = require('node:fs');",
      `const requests = ${JSON.stringify(requests)};`,
      'const replies = [];',
      'let sessionNewId = null;',
      "const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');",
      'const receive = (m) => {',
      "  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });",
      "  if (m.method === 'session/new') { sessionNewId = m.id; return requests.forEach(send); }",
      '  if (m.method) return;',
      '  replies.push(m);',
      '  if (replies.length < requests.length) return;',
      `  writeFileSync(${JSON.stringify(replies)}, JSON.stringify(replies));`,
      "  send({ id: sessionNewId, result: { sessionId: 'files-1' } });",
      '};',
      "let buffered = '';",
      "process.stdin.on('data', (chunk) => {",
      '  buffered += chunk;',
      "  const lines = buffered.split('\\n');",
      '  buffered = lines.pop();',
      '  for (const line of lines.filter(Boolean)) receive(JSON.parse(line));',
      '});',
      "process.stdin.on('end', () => process.exit(0));",
    ].join('\n')
  );
  return { script, replies };
}

it('answers file requests with method-not-found and touches no file', async () => {
  const lane = join(root, 'lane');
  mkdirSync(lane);
  const inside = join(lane, 'written.txt');
  const outside = join(root, 'outside', 'written.txt');
  const secret = join(root, 'secret.txt');
  writeFileSync(secret, 'private');
  const sessionId = 'files-1';
  const agent = writeFileRequestingAgent([
    { id: 'in', method: 'fs/write_text_file', params: { sessionId, path: inside, content: 'x' } },
    { id: 'out', method: 'fs/write_text_file', params: { sessionId, path: outside, content: 'x' } },
    { id: 'read', method: 'fs/read_text_file', params: { sessionId, path: secret } },
  ]);
  const client = new AcpSDKClient({
    command: process.execPath,
    args: [agent.script],
    cwd: lane,
    onSessionUpdate: () => {},
    onPermissionRequest: () => {},
    onPermissionWithdrawn: () => {},
    onError: (error) => {
      throw error;
    },
    onExit: () => {},
  });

  await client.start();
  await client.stop();

  const replies = JSON.parse(readFileSync(agent.replies, 'utf-8')) as RecordedReply[];
  const METHOD_NOT_FOUND = -32601;
  expect(replies.map(({ id, result, error }) => ({ id, result, code: error?.code }))).toEqual(
    ['in', 'out', 'read'].map((id) => ({ id, result: undefined, code: METHOD_NOT_FOUND }))
  );
  expect({ inside: existsSync(inside), outside: existsSync(outside) }).toEqual({
    inside: false,
    outside: false,
  });
});
