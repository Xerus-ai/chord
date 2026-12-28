/**
 * Saving an MCP server says which agents the user deselected
 * (devstation-tv8n.257). Main removes the server from those agents only, so
 * an agent the list could not read keeps its entry: the bug is a save that
 * leaves the deselection out, or that counts an agent the form never showed.
 *
 * The real MCP view and form run; only the Electron preload bridge is
 * supplied, and any call a test does not answer fails it.
 */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { McpProvidersResponse, McpServer } from '@shared/mcp/types';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

let answers: Record<string, () => unknown> = {};
let saves: unknown[][] = [];

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === 'mcp.saveServer') {
        saves.push(args);
        return { success: true };
      }
      const answer = answers[channel];
      if (!answer) throw new Error(`the MCP view asked the main process for ${channel}`);
      return answer();
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

document.documentElement.classList.add('chord-dark');

const { ModalProvider } = await import('@renderer/lib/modal/modal-provider');
const { ModalRenderer } = await import('@renderer/lib/modal/modal-renderer');
const { useModalStore } = await import('@renderer/lib/modal/modal-store');
const { McpView } = await import('@renderer/features/mcp/components/McpView');
const { ThemeContext } = await import('@renderer/lib/providers/theme-provider');

const agent = (id: string, name: string, supportsHttp = true): McpProvidersResponse => ({
  id,
  name,
  installed: true,
  supportsHttp,
});

const darkTheme = {
  theme: 'chord-dark' as const,
  setTheme: () => {},
  toggleTheme: () => {},
  effectiveTheme: 'chord-dark' as const,
};

function renderView(providers: string[]): void {
  const server: McpServer = { name: 'docs', transport: 'stdio', command: 'npx', providers };
  answers = {
    'mcp.loadAll': () => ({ success: true, data: { installed: [server], catalog: [] } }),
    'mcp.getProviders': () => ({
      success: true,
      data: [
        agent('claude', 'Claude Code'),
        agent('cursor', 'Cursor'),
        agent('codex', 'Codex', false),
      ],
    }),
    'telemetry.capture': () => ({ success: true }),
  };
  mount(
    <ThemeContext.Provider value={darkTheme}>
      <ModalProvider>
        <ModalRenderer />
        <McpView />
      </ModalProvider>
    </ThemeContext.Provider>,
    new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
}

async function click(find: () => HTMLElement | undefined): Promise<void> {
  await expect.poll(() => find() !== undefined).toBe(true);
  await userEvent.click(find()!);
}

const dialogButton = (label: RegExp) => () =>
  [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((button) =>
    label.test(button.textContent?.trim() ?? '')
  );

async function openServer(): Promise<void> {
  await click(() =>
    [...document.body.querySelectorAll<HTMLElement>('h3')].find((h) => h.textContent === 'docs')
  );
  await expect.poll(() => dialogButton(/^Save/)() !== undefined).toBe(true);
}

const toggle = (name: string) => click(dialogButton(new RegExp(`^${name}$`)));

/** Saves the open form; returns the agents it was saved to and the ones it named deselected. */
async function save(): Promise<{ providers: string[]; deselected: unknown }> {
  await click(dialogButton(/^Save/));
  await expect.poll(() => saves.length).toBe(1);
  const [server, deselected] = saves[0];
  return { providers: (server as McpServer).providers, deselected };
}

beforeEach(() => {
  saves = [];
});

afterEach(() => {
  useModalStore.getState().closeModal();
  unmountAll();
});

describe('saving an edited MCP server', () => {
  it('names the agent the user deselected', async () => {
    renderView(['claude', 'cursor']);
    await openServer();
    await toggle('Cursor');

    expect(await save()).toEqual({ providers: ['claude'], deselected: ['cursor'] });
  });

  it('names no agent the form did not show as selected', async () => {
    renderView(['claude']);
    await openServer();
    // Selected and deselected again: Cursor was never in the list the form opened with.
    await toggle('Cursor');
    await toggle('Cursor');

    expect(await save()).toEqual({ providers: ['claude'], deselected: [] });
  });
});
