/**
 * Links in rendered markdown (devstation-tv8n.157), in real Chromium with real
 * mouse buttons. The bug this catches: a middle click the renderer leaves to
 * Chromium, which asks main for a new window instead of the default browser.
 *
 * Only the preload bridge is supplied: it records the addresses main is asked
 * to open, and answers what the theme provider reads.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const opened: unknown[] = [];
let answer: { success: boolean; error?: string } = { success: true };

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === 'appSettings.getWithMeta') return { value: 'chord-dark' };
      if (channel === 'app.setWindowChromeTheme') return undefined;
      if (channel !== 'app.openExternal') throw new Error(`main was asked for ${channel}`);
      opened.push(args[0]);
      return answer;
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

const { MarkdownRenderer } = await import('@renderer/lib/ui/markdown-renderer');
const { ThemeProvider } = await import('@renderer/lib/providers/theme-provider');
const { Toaster } = await import('@renderer/lib/ui/sonner');

const DEV_SERVER = 'http://localhost:5173/x';
const prevented: boolean[] = [];
const recordDefault = (e: Event) => prevented.push(e.defaultPrevented);
/** Keeps a click the renderer left alone from really opening a window here. */
const stop = (e: Event) => e.preventDefault();

function render(content: string, variant: 'full' | 'compact') {
  for (const type of ['click', 'auxclick']) {
    window.addEventListener(type, recordDefault);
    window.addEventListener(type, stop);
  }
  return mount(
    <ThemeProvider>
      <MarkdownRenderer content={content} variant={variant} />
      <Toaster />
    </ThemeProvider>
  );
}

afterEach(() => {
  unmountAll();
  for (const type of ['click', 'auxclick']) {
    window.removeEventListener(type, recordDefault);
    window.removeEventListener(type, stop);
  }
  opened.length = 0;
  prevented.length = 0;
  answer = { success: true };
});

describe.each(['full', 'compact'] as const)('a link in %s markdown', (variant) => {
  it.each(['left', 'middle'] as const)(
    'opens in the browser once on a %s click',
    async (button) => {
      render(`[docs](${DEV_SERVER})`, variant);
      await page.getByRole('link', { name: 'docs' }).click({ button });
      expect(opened).toEqual([DEV_SERVER]);
      expect(prevented).toEqual([true]);
    }
  );

  it('opens nothing on a right click', async () => {
    render(`[docs](${DEV_SERVER})`, variant);
    await page.getByRole('link', { name: 'docs' }).click({ button: 'right' });
    expect(opened).toEqual([]);
  });

  it('is plain text when its address is not a web address', () => {
    const host = render('see [the notes](docs/notes.md) and [mail](mailto:a@example.com)', variant);
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent).toContain('see the notes and mail');
  });
});

it('says so when the browser could not be opened', async () => {
  answer = { success: false, error: 'no browser is installed' };
  render(`[docs](${DEV_SERVER})`, 'full');
  await page.getByRole('link', { name: 'docs' }).click();
  await expect.element(page.getByText('no browser is installed')).toBeVisible();
});
