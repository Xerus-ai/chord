/**
 * Adding a custom MCP server under a name that is already added (devstation-8ou1).
 * Main saves by name, so the bug is an add that overwrites the server of that
 * name and leaves the new one with its fields: switched off, or with its sign-in.
 *
 * The real MCP view and form run; only the Electron preload bridge is
 * supplied, and any call a test does not answer fails it.
 */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const saved: string[] = [];
const answers: Record<string, unknown> = {
  'mcp.loadAll': {
    success: true,
    data: {
      installed: [{ name: 'docs', transport: 'stdio', command: 'npx', providers: ['claude'] }],
      catalog: [],
    },
  },
  'mcp.getProviders': {
    success: true,
    data: [{ id: 'cursor', name: 'Cursor', installed: true, supportsHttp: true }],
  },
  'telemetry.capture': { success: true },
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === 'mcp.saveServer') {
        saved.push((args[0] as { name: string }).name);
        return { success: true };
      }
      if (!(channel in answers)) throw new Error(`the MCP view asked main for ${channel}`);
      return answers[channel];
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

const darkTheme = {
  theme: 'chord-dark' as const,
  setTheme: () => {},
  toggleTheme: () => {},
  effectiveTheme: 'chord-dark' as const,
};

const button = (label: RegExp, within = '') =>
  [...document.body.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((b) =>
    label.test(b.textContent?.trim() ?? '')
  );
const field = (placeholder: string) =>
  document.body.querySelector<HTMLInputElement>(`[role="dialog"] [placeholder="${placeholder}"]`);
const nameError = () => document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent;

afterEach(() => {
  useModalStore.getState().closeModal();
  unmountAll();
});

it('refuses a name that is already added, says why, and takes another', async () => {
  mount(
    <ThemeContext.Provider value={darkTheme}>
      <ModalProvider>
        <ModalRenderer />
        <McpView />
      </ModalProvider>
    </ThemeContext.Provider>,
    new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  await expect.poll(() => button(/Custom MCP/)).toBeDefined();
  await userEvent.click(button(/Custom MCP/)!);
  await expect.poll(field.bind(null, 'my-server')).not.toBeNull();
  await userEvent.fill(field('npx')!, 'npx');
  await userEvent.click(button(/Cursor$/, '[role="dialog"]')!);

  await userEvent.fill(field('my-server')!, ' docs ');
  await expect.poll(nameError).toMatch(/"docs" is already added/);
  expect(field('my-server')!.getAttribute('aria-invalid')).toBe('true');
  expect(button(/^Add$/, '[role="dialog"]')!.disabled).toBe(true);

  await userEvent.fill(field('my-server')!, 'docs-2');
  await expect.poll(nameError).toBeUndefined();
  await userEvent.click(button(/^Add$/, '[role="dialog"]')!);
  await expect.poll(() => saved).toEqual(['docs-2']);
});
