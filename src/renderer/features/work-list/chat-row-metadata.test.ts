import { describe, expect, it } from 'vitest';
import { cloudMessageToChatEntry, dbRowToChatEntry } from './chat-message-transform';

type Row = Parameters<typeof dbRowToChatEntry>[0];

function row(overrides: Partial<Row>): Row {
  return {
    id: 'row-1',
    workItemId: 'wi-1',
    senderType: 'human',
    senderId: 'user-1',
    senderName: 'Ada',
    content: 'hello',
    messageType: 'text',
    metadata: '{}',
    createdAt: 1_700_000_000,
    createdAtMs: 1_700_000_000_123,
    ...overrides,
  };
}

/** Metadata that parses to an object whose fields are missing or of the wrong type. */
const MALFORMED: Array<[messageType: string, metadata: Record<string, unknown>]> = [
  ['tool_call', { callId: 'c1', content: 'oops' }],
  ['tool_call', { callId: 'c1', content: [null] }],
  ['tool_call', { callId: 7 }],
  ['tool_call', { callId: 'c1', status: 'exploded' }],
  ['pull_request', {}],
  ['pull_request', { ...pullRequest(), prNumber: '12' }],
  ['artifact', {}],
  ['artifact', { artifactId: 5, title: 'Plan', meta: 'md' }],
  ['permission', {}],
  ['permission', { requestId: 'r1', name: 'Bash', options: 'allow' }],
  ['plan', {}],
  ['plan', { entries: 'oops' }],
  ['plan', { entries: [null] }],
  ['plan_approval', { steps: 'oops' }],
  ['plan_approval', { status: 'exploded' }],
  ['file_change', {}],
  ['file_change', { files: { name: 'a.ts' } }],
];

function pullRequest() {
  return {
    prNumber: 12,
    title: 'Add parser',
    branch: 'feat/parser',
    targetBranch: 'main',
    added: 3,
    removed: 1,
  };
}

function blocksOf(messageType: string, metadata: Record<string, unknown>) {
  const entry = dbRowToChatEntry(
    row({ messageType, senderType: 'agent', content: 'text', metadata: JSON.stringify(metadata) })
  );
  if (entry.kind !== 'message') throw new Error(`expected a message entry, got ${entry.kind}`);
  return entry.blocks;
}

describe('dbRowToChatEntry malformed fields (devstation-tv8n.150)', () => {
  it.each(MALFORMED)('degrades a local %s row with %j', (messageType, metadata) => {
    expect(
      dbRowToChatEntry(row({ messageType, metadata: JSON.stringify(metadata) }))
    ).toMatchObject({ kind: 'system-event', id: 'row-1', degraded: true });
  });

  it('degrades only the bad row of a cloud page', () => {
    const cloud = (id: string, message_type: string, metadata: Record<string, unknown>) => ({
      id,
      work_item_id: 'wi-1',
      session_id: null,
      sender_id: null,
      sender_type: 'agent' as const,
      sender_name: null,
      content: 'hi',
      message_type,
      metadata,
      created_at: '2026-09-14T00:00:00.250Z',
    });

    const entries = [
      cloud('a', 'text', {}),
      cloud('b', 'tool_call', { callId: 'c1', content: 'oops' }),
      cloud('c', 'pull_request', pullRequest()),
    ].map(cloudMessageToChatEntry);

    expect(entries.map((e) => [e.id, e.kind])).toEqual([
      ['a', 'message'],
      ['b', 'system-event'],
      ['c', 'message'],
    ]);
  });
});

describe('dbRowToChatEntry readable rows (devstation-tv8n.150)', () => {
  it('joins the text of a tool call and skips content without any', () => {
    expect(
      blocksOf('tool_call', {
        callId: 'c1',
        kind: 'read',
        content: [{ type: 'text', text: 'one' }, { type: 'diff' }, { type: 'text', text: 'two' }],
      })
    ).toMatchObject([{ type: 'tool-call-rich', data: { kind: 'read', content: 'one\n\ntwo' } }]);
  });

  it('shows a tool kind this build does not know as unknown', () => {
    expect(blocksOf('tool_call', { callId: 'c1', kind: 'teleport' })).toMatchObject([
      { type: 'tool-call-rich', data: { kind: 'unknown' } },
    ]);
  });

  it('keeps an old tool call without a call id as its summary', () => {
    expect(blocksOf('tool_call', {})).toEqual([{ type: 'tool-call', summary: 'text' }]);
  });

  it('reads an explicit null as an absent field', () => {
    expect(
      blocksOf('tool_call', { callId: 'c1', name: null, status: null, kind: null, content: null })
    ).toMatchObject([
      { type: 'tool-call-rich', data: { name: 'text', status: 'completed', kind: 'unknown' } },
    ]);
  });

  it('carries every field of a pull request card', () => {
    const data = { ...pullRequest(), checksText: '3 passed', checksPassed: true, url: 'https://x' };
    expect(blocksOf('pull_request', data)).toEqual([{ type: 'pr-card', data }]);
    expect(blocksOf('pull_request', pullRequest())).toEqual([
      { type: 'pr-card', data: pullRequest() },
    ]);
  });

  it('keeps an artifact from before ids were stored', () => {
    expect(blocksOf('artifact', { title: 'Plan', meta: 'md' })).toEqual([
      { type: 'artifact', data: { title: 'Plan', meta: 'md' } },
    ]);
  });

  it('titles a permission by its name and reads only a text command', () => {
    const permission = { requestId: 'r1', name: 'Bash' };
    expect(blocksOf('permission', { ...permission, input: { command: 'ls' } })).toEqual([
      { type: 'permission', ...permission, title: 'Bash', command: 'ls', options: [] },
    ]);
    expect(blocksOf('permission', { ...permission, input: { command: ['ls'] } })).toEqual([
      { type: 'permission', ...permission, title: 'Bash', command: undefined, options: [] },
    ]);
  });

  it('counts a plan entry as done by its flag or its status', () => {
    expect(
      blocksOf('plan', {
        entries: [
          { text: 'a', completed: true },
          { text: 'b', status: 'completed' },
          { text: 'c', status: 'pending' },
        ],
      })
    ).toMatchObject([{ type: 'plan', completedCount: 2, totalCount: 3 }]);
  });

  it('answers a cloud plan approval by its request id, and keeps an expired one', () => {
    expect(
      blocksOf('plan_approval', { requestId: 'r1', status: 'expired', planMarkdown: '# P' })
    ).toMatchObject([
      { type: 'plan-approval', planItemId: 'r1', status: 'expired', planMarkdown: '# P' },
    ]);
  });

  it('lists the changed files', () => {
    const files = [{ name: 'a.ts', added: 1, removed: 0 }];
    expect(blocksOf('file_change', { files })).toEqual([{ type: 'file-badges', files }]);
  });
});
