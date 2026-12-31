/**
 * Who wrote a turn (devstation-eu3h.6): where a chat holds turns of more than
 * one agent, the real transcript list names the agent at each change of
 * speaker, before the turn's own words. A chat of one agent has no names.
 */
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { TranscriptItem } from '@renderer/features/work-list/transcript-rows';
import { mount, unmountAll } from './mount';
import '@renderer/index.css';

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'account.getSession') return { user: null, isSignedIn: false };
      if (channel === 'appSettings.getWithMeta') return { value: null };
      if (channel === 'app.setWindowChromeTheme') return undefined;
      throw new Error(`the transcript asked the main process for ${channel}`);
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

const { ThemeProvider } = await import('@renderer/lib/providers/theme-provider');
const { TranscriptList } = await import('@renderer/features/work-list/transcript-list');

afterEach(unmountAll);

function turn(id: string, agentName: string, text: string): TranscriptItem {
  return {
    sort: 0,
    type: 'turn',
    turn: {
      id,
      workItemId: 'wi-1',
      agentName,
      items: [{ kind: 'text', id: `${id}-text`, text }],
      status: 'complete',
      timestamp: 100,
    },
  };
}

/** The list in a pane tall enough to draw every row, once `lastWords` are on screen. */
async function renderTranscript(items: TranscriptItem[], lastWords: string): Promise<HTMLElement> {
  const view = mount(
    <ThemeProvider>
      <div style={{ height: 900, width: 700, display: 'flex', flexDirection: 'column' }}>
        <TranscriptList
          items={items}
          workItemId="wi-1"
          workspaceRoot={null}
          followKey={String(items.length)}
          onOpenArtifact={() => {}}
          checkpoints={null}
        />
      </div>
    </ThemeProvider>
  );
  const transcript = view.querySelector<HTMLElement>('[data-testid="chat-transcript"]')!;
  await expect.poll(() => transcript.innerText).toContain(lastWords);
  return transcript;
}

/** The rows' text as drawn, in row order; `innerText` leaves out what is not displayed. */
const readRows = (transcript: HTMLElement) =>
  [...transcript.querySelectorAll<HTMLElement>('[data-index]')]
    .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
    .map((rowElement) => rowElement.innerText.split('\n').filter((line) => line.trim() !== ''));

describe('TranscriptList agent names', () => {
  it('names the agent above its words at each change of speaker, and only there', async () => {
    const transcript = await renderTranscript(
      [
        turn('t1', 'Claude Code', 'I wrote the parser.'),
        turn('t2', 'Claude Code', 'And its tests.'),
        turn('t3', 'Codex', 'I reviewed the parser.'),
        turn('t4', 'Claude Code', 'Fixed what you found.'),
      ],
      'Fixed what you found.'
    );

    const rows = readRows(transcript);
    expect(rows.map((lines) => lines[0])).toEqual([
      'Claude Code',
      'And its tests.',
      'Codex',
      'Claude Code',
    ]);
    expect(rows[2]).toContain('I reviewed the parser.');
  });

  it('gives a screen reader the name as text, before the turn it belongs to', async () => {
    const transcript = await renderTranscript(
      [turn('t1', 'Claude Code', 'I wrote the parser.'), turn('t2', 'Codex', 'I reviewed it.')],
      'I reviewed it.'
    );

    await expect.element(transcript).toMatchAriaInlineSnapshot(`
      - text: Claude Code
      - paragraph: I wrote the parser.
      - button "Copy"
      - text: Codex
      - paragraph: I reviewed it.
      - button "Copy"
    `);
  });

  it('adds nothing to a chat with one agent', async () => {
    const transcript = await renderTranscript(
      [
        turn('t1', 'Claude Code', 'I wrote the parser.'),
        turn('t2', 'Claude Code', 'And its tests.'),
      ],
      'And its tests.'
    );

    expect(transcript.innerText).not.toContain('Claude Code');
  });

  it('leaves no space where a name would be in a chat with one agent', async () => {
    const transcript = await renderTranscript(
      [turn('t1', 'Claude Code', 'I wrote the parser.')],
      'I wrote the parser.'
    );

    const rowElement = transcript.querySelector('[data-index="0"]')!;
    const words = rowElement.querySelector('[title^="Claude Code"]')!;
    expect(words.getBoundingClientRect().top).toBe(rowElement.getBoundingClientRect().top);
  });

  it('names both agents once a second one answers in a chat already on screen', async () => {
    const first = turn('t1', 'Claude Code', 'I wrote the parser.');
    const second = turn('t2', 'Codex', 'I reviewed it.');
    function LiveChat() {
      const [items, setItems] = useState([first]);
      return (
        <ThemeProvider>
          <button onClick={() => setItems([first, second])}>Codex answers</button>
          <div style={{ height: 900, width: 700, display: 'flex', flexDirection: 'column' }}>
            <TranscriptList
              items={items}
              workItemId="wi-1"
              workspaceRoot={null}
              followKey={String(items.length)}
              onOpenArtifact={() => {}}
              checkpoints={null}
            />
          </div>
        </ThemeProvider>
      );
    }
    const view = mount(<LiveChat />);
    const transcript = view.querySelector<HTMLElement>('[data-testid="chat-transcript"]')!;
    await expect.poll(() => transcript.innerText).toContain('I wrote the parser.');
    expect(transcript.innerText).not.toContain('Claude Code');

    view.querySelector('button')!.click();
    await expect.poll(() => transcript.innerText).toContain('I reviewed it.');
    expect(readRows(transcript).map((lines) => lines[0])).toEqual(['Claude Code', 'Codex']);
  });
});
