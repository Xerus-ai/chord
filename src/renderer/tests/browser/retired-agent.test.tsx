/**
 * What a person sees of an agent Chord no longer runs (Gemini): an old terminal says so instead of
 * failing to connect, and Settings says so of a stored default until it is settled. Only the
 * preload bridge is supplied, answering as main does for a profile that used it.
 */
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const saved: unknown[][] = [];
const asked: string[] = [];
let storedDefault = 'gemini';

const ANSWERS: Record<string, (...args: unknown[]) => unknown> = {
  'appSettings.getWithMeta': (key) => ({
    value: key === 'defaultAgent' ? storedDefault : null,
    defaults: key === 'defaultAgent' ? 'claude' : null,
    overrides: {},
  }),
  'app.setWindowChromeTheme': () => undefined,
  'appSettings.update': (...args) => {
    saved.push(args);
    storedDefault = args[1] as string;
  },
  'dependencies.getAll': () => ({
    claude: { id: 'claude', category: 'agent', status: 'available' },
  }),
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: unknown[]) => {
      asked.push(channel);
      const answer = ANSWERS[channel];
      if (!answer) throw new Error(`the page asked the main process for ${channel}`);
      return answer(...args);
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

// The cards and the view registry import each other; the app enters that cycle at the registry.
await import('@renderer/app/view-registry');
const { ThemeProvider } = await import('@renderer/lib/providers/theme-provider');
const { SessionPanel } = await import('@renderer/features/work-list/session-panel');
const { default: DefaultAgentSettingsCard } = await import(
  '@renderer/features/settings/components/DefaultAgentSettingsCard'
);

type Session = ComponentProps<typeof SessionPanel>['session'];

afterEach(unmountAll);

describe('an old terminal of a retired agent', () => {
  it('says the agent is no longer supported, and asks main to start nothing', async () => {
    mount(
      <SessionPanel
        session={{ id: 's1', kind: 'terminal', agentProviderId: 'gemini' } as Session}
      />
    );

    await expect
      .element(page.getByRole('heading', { name: 'Gemini is no longer supported' }))
      .toBeVisible();
    await expect.element(page.getByText(/files on this computer are untouched/)).toBeVisible();
    expect(page.getByText('Terminal failed to connect').query()).toBeNull();
    expect(asked.filter((channel) => /^(agentSessions|pty)\./.test(channel))).toEqual([]);
  });
});

describe('a retired default agent in Settings', () => {
  it('is named with what is used instead, until Keep settles it', async () => {
    mount(
      <ThemeProvider>
        <DefaultAgentSettingsCard />
      </ThemeProvider>
    );

    const note = page.getByText(/Your default was Gemini, which Chord no longer supports/);
    await expect.element(note).toBeVisible();
    await page.getByRole('button', { name: 'Keep Claude Code' }).click();

    await expect.poll(() => saved).toEqual([['defaultAgent', 'claude']]);
    await expect.poll(() => note.query()).toBeNull();
    // The pressed button is gone; the keyboard is on the choice it settled.
    await expect.element(page.getByRole('combobox', { name: 'Default agent' })).toHaveFocus();
  });
});
