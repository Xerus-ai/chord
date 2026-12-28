/**
 * Settings -> MCP after a change only some agents took (devstation-tv8n.258).
 * The main process updates every agent's config it can and then reports the ones
 * it could not, so a failed save or remove has still changed what is installed:
 * the list must show that, not the state from before. And an HTTP server Codex
 * already holds can be taken off Codex, though Chord cannot add one there.
 *
 * Only the Electron preload bridge is supplied: it holds the installed servers
 * the way the agents' config files do; any other call fails the test.
 */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { McpProvidersResponse, McpServer } from '@shared/mcp/types';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const UNREADABLE = 'Failed to update MCP config for gemini: Unexpected token } in settings.json';

const agent = (id: string, name: string, supportsHttp: boolean): McpProvidersResponse => ({
  id,
  name,
  supportsHttp,
  installed: true,
});
const AGENTS = [
  agent('claude', 'Claude Code', true),
  agent('gemini', 'Gemini', true),
  agent('codex', 'Codex', false),
];

let installed: McpServer[] = [];
let saved: McpServer[] = [];
/** The agent whose config cannot be read: it keeps its entry and fails every change. */
let unreadableAgent: string | null = null;

/** What the main process does with a change: each agent but the unreadable one takes it. */
function applyToAgents(name: string, next: McpServer | null) {
  const before = installed.find((s) => s.name === name);
  const providers = AGENTS.map((a) => a.id).filter((id) =>
    id === unreadableAgent ? before?.providers.includes(id) : next?.providers.includes(id)
  );
  installed = installed.filter((s) => s.name !== name);
  if (providers.length > 0) installed.push({ ...(next ?? before!), providers });
  return unreadableAgent ? { success: false, error: UNREADABLE } : { success: true };
}

const handlers: Record<string, (arg: never) => unknown> = {
  'mcp.loadAll': () => ({ success: true, data: structuredClone({ installed, catalog: [] }) }),
  'mcp.getProviders': () => ({ success: true, data: AGENTS }),
  'mcp.saveServer': (server: McpServer) => {
    saved.push(server);
    return applyToAgents(server.name, server);
  },
  'mcp.removeServer': (name: string) => applyToAgents(name, null),
  'appSettings.getWithMeta': () => ({ value: {}, defaults: {}, overrides: {} }),
  'telemetry.capture': () => ({ success: true }),
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, arg: never) => {
      const handler = handlers[channel];
      if (!handler) throw new Error(`the MCP UI asked the main process for ${channel}`);
      return handler(arg);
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
const { Toaster } = await import('@renderer/lib/ui/toaster');
const { ThemeContext } = await import('@renderer/lib/providers/theme-provider');

const darkTheme = {
  theme: 'chord-dark' as const,
  setTheme: () => {},
  toggleTheme: () => {},
  effectiveTheme: 'chord-dark' as const,
};

let list: HTMLElement;

function openMcpSettings(servers: McpServer[]): void {
  installed = servers;
  list = mount(
    <ThemeContext.Provider value={darkTheme}>
      <ModalProvider>
        <ModalRenderer />
        <McpView />
        <Toaster />
      </ModalProvider>
    </ThemeContext.Provider>,
    new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
}

/** Rejections no one handled: a failure the app reports must not also become one of these. */
let unhandled: string[] = [];
window.addEventListener('unhandledrejection', (event) => unhandled.push(String(event.reason)));

beforeEach(() => {
  saved = [];
  unhandled = [];
  unreadableAgent = null;
});

afterEach(() => {
  useModalStore.getState().closeModal();
  unmountAll();
});

/** A button's label, without its logo or the shortcut hint a confirm button shows beside it. */
function buttonLabel(button: HTMLElement): string {
  const label = button.cloneNode(true) as HTMLElement;
  label.querySelectorAll('[data-slot="kbd-group"], [role="img"]').forEach((hint) => hint.remove());
  return label.textContent?.trim() ?? '';
}

async function dialogButton(name: string): Promise<HTMLButtonElement> {
  let found: HTMLButtonElement | undefined;
  await expect
    .poll(() => {
      found = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (element) => buttonLabel(element) === name
      );
      return found !== undefined;
    })
    .toBe(true);
  return found!;
}

const dialogText = () => document.body.querySelector('[role="dialog"]')?.textContent ?? '';

const commandInput = () =>
  document.body.querySelector<HTMLInputElement>('[role="dialog"] [placeholder="npx"]')!;

/** The agents the listed servers are synced to, by the logos their cards show. */
const syncedAgents = () =>
  [...list.querySelectorAll('[role="button"] :is([role="img"], img)')]
    .map((logo) => logo.getAttribute('aria-label') ?? logo.getAttribute('alt') ?? '')
    .filter((label) => AGENTS.some((a) => a.name === label));

async function openServer(name: string): Promise<void> {
  const card = () =>
    [...list.querySelectorAll<HTMLElement>('[role="button"]')].find((element) =>
      element.textContent?.includes(name)
    );
  await expect.poll(() => card() !== undefined).toBe(true);
  await userEvent.click(card()!);
}

describe('MCP list after a change some agents did not take', () => {
  it('shows what a partly failed save wrote, with the error still in the dialog', async () => {
    unreadableAgent = 'gemini';
    openMcpSettings([
      { name: 'docs', transport: 'stdio', command: 'old-cmd', providers: ['claude'] },
    ]);

    await openServer('docs');
    await userEvent.fill(commandInput(), 'new-cmd');
    await userEvent.click(await dialogButton('Codex'));
    await userEvent.click(await dialogButton('Save'));
    await expect.poll(dialogText).toContain(UNREADABLE);

    await expect.poll(syncedAgents).toEqual(['Claude Code', 'Codex']);
    expect(dialogText()).toContain(UNREADABLE);
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => useModalStore.getState().isOpen).toBe(false);
    await openServer('docs');
    await dialogButton('Save');
    expect(commandInput().value).toBe('new-cmd');
  });

  it('drops a server from the list when only an agent without it failed the remove', async () => {
    unreadableAgent = 'gemini';
    openMcpSettings([
      { name: 'docs', transport: 'stdio', command: 'npx', providers: ['claude'] },
      { name: 'other', transport: 'stdio', command: 'npx', providers: ['claude'] },
    ]);

    await openServer('docs');
    await userEvent.click(await dialogButton('Remove'));
    await expect.poll(dialogText).toContain('from all agents');
    await userEvent.click(await dialogButton('Remove'));

    await expect.poll(() => document.body.textContent).toContain('Failed to remove server');
    await expect.poll(() => list.textContent).not.toContain('docs');
    expect(list.textContent).toContain('other');
    expect(unhandled).toEqual([]);
  });
});

describe('agents an HTTP server can be synced to', () => {
  const remote = (providers: string[]): McpServer => ({
    name: 'remote',
    transport: 'http',
    url: 'https://mcp.example.com',
    providers,
  });

  it('takes the server off Codex when it is deselected, and a misclick can be undone', async () => {
    openMcpSettings([remote(['claude', 'codex'])]);
    await openServer('remote');

    const codex = await dialogButton('Codex');
    const pressed = () => codex.getAttribute('aria-pressed');
    await userEvent.click(codex);
    await expect.poll(pressed).toBe('false');
    await userEvent.click(codex);
    await expect.poll(pressed).toBe('true');
    await userEvent.click(codex);
    await expect.poll(pressed).toBe('false');
    await userEvent.click(await dialogButton('Save'));

    await expect.poll(() => saved.map((s) => s.providers)).toEqual([['claude']]);
  });

  it('does not offer Codex an HTTP server it does not hold', async () => {
    openMcpSettings([remote(['claude'])]);
    await openServer('remote');

    expect((await dialogButton('Codex')).disabled).toBe(true);
    expect((await dialogButton('Gemini')).disabled).toBe(false);
  });
});
