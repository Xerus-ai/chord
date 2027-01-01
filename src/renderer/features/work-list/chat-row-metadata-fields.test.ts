import { describe, expect, it } from 'vitest';
import { dbRowToChatEntry } from './chat-message-transform';

const read = (messageType: string, metadata: unknown, senderType = 'agent') =>
  dbRowToChatEntry({
    id: 'r',
    workItemId: 'w',
    senderType,
    senderId: null,
    senderName: null,
    content: 'text',
    messageType,
    metadata: typeof metadata === 'string' ? metadata : JSON.stringify(metadata),
    createdAt: 1,
    createdAtMs: 1000,
  });

const pr = { prNumber: 1, title: 't', branch: 'b', targetBranch: 'm', added: 1, removed: 0 };
const option = { optionId: 'allow', name: 'Allow', kind: 'allow_once' };
const file = { name: 'a.ts', added: 1, removed: 0 };
const without = (o: object, key: string) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/**
 * Each field a card is drawn from, one at a time: a check loosened on any of
 * them would draw a card with a hole in it (`#undefined`).
 */
describe('chat row metadata, field by field (devstation-tv8n.150)', () => {
  it.each(Object.keys(pr))('degrades a pull request without %s', (key) => {
    expect(read('pull_request', without(pr, key))).toMatchObject({ degraded: true });
  });

  it.each([
    ['permission', { name: 'Bash' }],
    ['permission', { requestId: 'r' }],
    ...Object.keys(option).map((k) => [
      'permission',
      { requestId: 'r', name: 'n', options: [without(option, k)] },
    ]),
    ['permission', { requestId: 'r', name: 'n', input: 'ls' }],
    ['plan', { entries: [{}] }],
    ...Object.keys(file).map((k) => ['file_change', { files: [without(file, k)] }]),
  ] as Array<[string, object]>)('degrades %s with %j', (type, meta) => {
    expect(read(type, meta)).toMatchObject({ degraded: true });
  });

  it.each(['{', '[]'])('keeps the agent sender when metadata is %s', (raw) => {
    expect(read('text', raw)).toMatchObject({ degraded: true, sender: 'agent' });
  });

  it('keeps a stored permission title and options', () => {
    const meta = { requestId: 'r', name: 'n', title: 'Run it', options: [option] };
    expect(read('permission', meta)).toMatchObject({
      blocks: [{ title: 'Run it', options: [option] }],
    });
  });

  it.each(['read', 'edit', 'execute', 'search', 'fetch'])('keeps tool kind %s', (kind) => {
    expect(read('tool_call', { callId: 'c', kind })).toMatchObject({
      blocks: [{ data: { kind } }],
    });
  });

  it.each(['pending', 'in_progress', 'completed', 'failed'])('keeps tool status %s', (status) => {
    expect(read('tool_call', { callId: 'c', status })).toMatchObject({
      blocks: [{ data: { status } }],
    });
  });

  it.each(['pending', 'approved', 'rejected', 'adjusted'])(
    'keeps plan approval status %s',
    (status) => {
      expect(read('plan_approval', { status })).toMatchObject({ blocks: [{ status }] });
    }
  );

  it('carries every plan approval field', () => {
    const meta = {
      artifactId: 'a',
      planItemId: 'p',
      requestId: 'q',
      title: 'T',
      overview: 'O',
      steps: [{ text: 's', completed: true }],
      rationale: 'why',
    };
    expect(read('plan_approval', meta)).toMatchObject({
      blocks: [
        {
          artifactId: 'a',
          planItemId: 'p',
          title: 'T',
          overview: 'O',
          steps: meta.steps,
          rationale: 'why',
        },
      ],
    });
    expect(read('plan_approval', {})).toMatchObject({
      blocks: [{ artifactId: '', title: 'Implementation Plan', overview: '', steps: [] }],
    });
  });

  it('turns explicit nulls into absent fields on a card', () => {
    const entry = read('pull_request', { ...pr, url: null, checksText: null });
    expect(entry).toMatchObject({ blocks: [{ data: { url: undefined, checksText: undefined } }] });
  });
});
