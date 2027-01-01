import type { CloudChatMessage } from '@chord/protocol';
import { describe, expect, it } from 'vitest';
import { buildCloudTranscript } from '@renderer/features/cloud-source/participant-timeline';
import { cloudMessageToChatEntry } from './chat-message-transform';
import { selectThreadEntries, type TranscriptItem } from './transcript-rows';

function message(id: string, overrides: Partial<CloudChatMessage> = {}): CloudChatMessage {
  return {
    id,
    work_item_id: 'wi-1',
    session_id: 'sess-1',
    sender_id: null,
    sender_type: 'agent',
    sender_name: null,
    content: 'hi',
    message_type: 'tool_call',
    metadata: { callId: 'c1', content: 'oops' },
    created_at: '2026-09-14T00:00:00.250Z',
    ...overrides,
  };
}

const badAgent = message('bad-agent');
const badHuman = message('bad-human', { sender_type: 'human' });
const badCommit = message('bad-commit', {
  message_type: 'commit',
  metadata: [] as unknown as CloudChatMessage['metadata'],
});
const turn = message('turn-row', {
  message_type: 'agent_turn',
  metadata: { turnId: 'turn-1', items: [{ kind: 'text', id: 't', text: 'done' }] },
});

const entryIds = (rows: TranscriptItem[]) =>
  rows.flatMap((row) => (row.type === 'message' ? [row.entry.id] : []));

// A chat hides readable agent rows, because the turn already shows the reply.
// An unreadable one must not announce a loss the reader never had.
describe('unreadable agent rows in a transcript (devstation-tv8n.150)', () => {
  it("are left out of the owner's thread, unlike a person's or a commit", () => {
    const entries = [badAgent, badHuman, badCommit].map(cloudMessageToChatEntry);
    expect(selectThreadEntries(entries).map((e) => e.id)).toEqual(['bad-human', 'bad-commit']);
  });

  it("are left out of a teammate's feed that has turns", () => {
    expect(entryIds(buildCloudTranscript([badAgent, badHuman, badCommit, turn], []))).toEqual([
      'bad-human',
      'bad-commit',
    ]);
  });

  it('are shown in a feed without turns, where agent rows are the reply', () => {
    expect(entryIds(buildCloudTranscript([badAgent, badHuman], []))).toEqual([
      'bad-agent',
      'bad-human',
    ]);
  });
});
