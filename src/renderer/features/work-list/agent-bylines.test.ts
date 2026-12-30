import { describe, expect, it } from 'vitest';
import { findAgentBylines } from './agent-bylines';
import type { ChatEntry } from './chat-types';
import type { TranscriptItem } from './transcript-rows';

function turn(id: string, agentName: string): TranscriptItem {
  return {
    sort: 0,
    type: 'turn',
    turn: { id, workItemId: 'w', agentName, items: [], status: 'complete', timestamp: 0 },
  };
}

function message(id: string, sender: 'human' | 'agent', name: string): TranscriptItem {
  const entry: ChatEntry = {
    kind: 'message',
    id,
    sender,
    senderId: null,
    name,
    initials: '',
    time: '',
    blocks: [],
    createdAt: 0,
    createdAtMs: 0,
  };
  return { sort: 0, type: 'message', entry };
}

function systemRow(id: string): TranscriptItem {
  const entry: ChatEntry = {
    kind: 'system-event',
    id,
    commitHash: '',
    message: 'Reset to an earlier turn.',
    createdAt: 0,
    createdAtMs: 0,
  };
  return { sort: 0, type: 'message', entry };
}

function divider(ordinal: number): TranscriptItem {
  return { sort: 0, type: 'divider', key: `divider:${ordinal}`, ordinal, startedAt: 0 };
}

const prompt = (id: string) => message(id, 'human', 'Ana');
const bylines = (items: TranscriptItem[]) => [...findAgentBylines(items)];

describe('findAgentBylines', () => {
  it('names nothing in a chat with one agent, across prompts and sessions', () => {
    expect(
      bylines([
        divider(1),
        prompt('p1'),
        turn('t1', 'Claude Code'),
        divider(2),
        prompt('p2'),
        turn('t2', 'Claude Code'),
      ])
    ).toEqual([]);
  });

  it('names nothing where only people wrote, whatever they are called', () => {
    expect(bylines([prompt('p1'), message('p2', 'human', 'Codex')])).toEqual([]);
  });

  it('names each agent where the speaker changes, the first and a returning one included', () => {
    expect(
      bylines([
        divider(1),
        prompt('p1'),
        turn('t1', 'Claude Code'),
        divider(2),
        turn('t2', 'Codex'),
        divider(1),
        turn('t3', 'Claude Code'),
      ])
    ).toEqual([
      [2, 'Claude Code'],
      [4, 'Codex'],
      [6, 'Claude Code'],
    ]);
  });

  it('does not repeat the name when the same agent goes on after a prompt, an event or a divider', () => {
    expect(
      bylines([
        turn('t1', 'Claude Code'),
        turn('t2', 'Codex'),
        prompt('p1'),
        turn('t3', 'Codex'),
        systemRow('s1'),
        turn('t4', 'Codex'),
        divider(3),
        turn('t5', 'Codex'),
      ])
    ).toEqual([
      [0, 'Claude Code'],
      [1, 'Codex'],
    ]);
  });

  it('names the agents of replies stored as plain chat rows (pty era)', () => {
    expect(
      bylines([
        message('r1', 'agent', 'Claude Code'),
        message('r2', 'agent', 'Claude Code'),
        prompt('p1'),
        message('r3', 'agent', 'Codex'),
      ])
    ).toEqual([
      [0, 'Claude Code'],
      [3, 'Codex'],
    ]);
  });

  it('does not take turns stored without their agent for a second agent', () => {
    expect(
      bylines([turn('t1', 'Chord Agent'), turn('t2', 'Agent'), turn('t3', 'Claude Code')])
    ).toEqual([]);
  });

  it('keeps such a turn from reading as the agent before it, where two are known', () => {
    expect(
      bylines([
        turn('t1', 'Claude Code'),
        turn('t2', 'Chord Agent'),
        turn('t3', 'Claude Code'),
        turn('t4', 'Codex'),
      ])
    ).toEqual([
      [0, 'Claude Code'],
      [1, 'Chord Agent'],
      [2, 'Claude Code'],
      [3, 'Codex'],
    ]);
  });
});
