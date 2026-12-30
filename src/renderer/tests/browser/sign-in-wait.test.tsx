/**
 * The wait for the browser on the sign-in screen, in real Chromium. The bugs these catch: the
 * only control stayed disabled until sign-in settled, up to five minutes, with nothing saying
 * to look at the browser and no way out; a failure was not announced to a screen reader; and a
 * call that never reached main was blamed on the person's internet.
 *
 * Only the preload bridge is supplied. `account.signIn` stays open until the test answers it,
 * as main's does, and `account.cancelSignIn` answers it as cancelled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

type Answer =
  | { success: true; user: { username: string } }
  | { success: false; cancelled: boolean; error: string };

let answerSignIn: ((answer: Answer) => void) | null = null;
let failSignIn: ((error: Error) => void) | null = null;
/** Main's answer to a cancel that arrives after the sign-in is past the browser: it goes on. */
let pastTheBrowser = false;
let cancelCallFails = false;
const cancelled: Answer = { success: false, cancelled: true, error: 'Sign-in was cancelled.' };

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'app.getDesktopCompatibility')
        return { state: 'supported', current: '1.0.0', minimum: '0.1.0' };
      if (channel === 'app.getPublicUrls') return { terms: null, privacy: null };
      if (channel === 'account.getSession')
        return { user: null, isSignedIn: false, hasAccount: true, authState: 'signed_out' };
      if (channel === 'account.checkHealth') return true;
      if (channel === 'account.signIn')
        return new Promise<Answer>((resolve, reject) => {
          answerSignIn = resolve;
          failSignIn = reject;
        });
      if (channel === 'account.cancelSignIn') {
        if (cancelCallFails) throw new Error("Error invoking remote method 'account.cancelSignIn'");
        return pastTheBrowser ? undefined : answerSignIn?.(cancelled);
      }
      throw new Error(`the screen asked the main process for ${channel}`);
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

const { AuthGate } = await import('@renderer/features/auth/auth-gate');
const { Toaster } = await import('@renderer/lib/ui/toaster');
const { AccountTab } = await import('@renderer/features/settings/components/AccountTab');

const onAuthenticated = vi.fn();

beforeEach(() => {
  answerSignIn = null;
  failSignIn = null;
  pastTheBrowser = false;
  cancelCallFails = false;
  onAuthenticated.mockClear();
});

afterEach(unmountAll);

const button = (view: HTMLElement, name: RegExp) =>
  [...view.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''));

/** The sign-in screen past its boot sequence, with Sign in pressed and main waiting. */
async function waitingScreen(): Promise<HTMLElement> {
  const view = mount(<AuthGate onAuthenticated={onAuthenticated} />);
  await vi.waitFor(() => expect(button(view, /^Sign in$/)?.disabled).toBe(false), {
    timeout: 5000,
  });
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await vi.waitFor(() => expect(answerSignIn).not.toBeNull());
  return view;
}

const alertText = (view: HTMLElement) =>
  view.querySelector('[role="alert"]')?.textContent?.trim() ?? '';

describe('waiting for the browser', () => {
  it('says to finish in the browser, with Cancel under the keyboard', async () => {
    const view = await waitingScreen();
    await vi.waitFor(() => expect(document.activeElement).toBe(button(view, /^Cancel$/)));
    // read out with the focused control, so it is heard however busy the screen reader is
    await expect
      .element(page.getByRole('button', { name: 'Cancel', exact: true }))
      .toHaveAccessibleDescription('Finish in your browser, then come back here.');
    expect(view.textContent).toContain('Finish in your browser, then come back here.');
  });

  it('Cancel brings back a pressable, focused Sign in and shows no error', async () => {
    const view = await waitingScreen();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await vi.waitFor(() => expect(button(view, /^Sign in$/)?.disabled).toBe(false));
    expect(document.activeElement).toBe(button(view, /^Sign in$/));
    expect(button(view, /^Cancel$/)).toBeUndefined();
    expect(alertText(view)).toBe('');
    expect(view.textContent).not.toMatch(/cancelled|finish.*browser/i);
  });

  // Enter held on one of the two repeats into the other once the focus has moved there.
  it.each(['Cancel', 'Sign in'])('a held Enter does not press %s', async (name) => {
    const view = await waitingScreen();
    if (name === 'Sign in') answerSignIn!(cancelled);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(button(view, new RegExp(`^${name}$`)))
    );
    const press = (repeat: boolean) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true })
      );
    expect(press(true)).toBe(false);
    expect(press(false)).toBe(true);
  });

  it('focus the person moved elsewhere stays there when the wait ends', async () => {
    const view = await waitingScreen();
    await vi.waitFor(() => expect(document.activeElement).toBe(button(view, /^Cancel$/)));
    (document.activeElement as HTMLElement).blur();
    answerSignIn!({ success: false, cancelled: false, error: 'The sign-in server is silent.' });
    await vi.waitFor(() => expect(alertText(view)).not.toBe(''));
    expect(document.activeElement).toBe(document.body);
  });

  it('a sign-in that landed before Cancel reached it still signs the person in', async () => {
    await waitingScreen();
    pastTheBrowser = true;
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    answerSignIn!({ success: true, user: { username: 'ada' } });
    await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledTimes(1));
  });

  // Main never heard it: the poll goes on, so the screen must not look as if it had ended.
  it('a Cancel that did not reach main says so, and can be pressed again', async () => {
    const view = await waitingScreen();
    cancelCallFails = true;
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await cancel.click();
    await vi.waitFor(() => expect(alertText(view)).toBe('Chord could not cancel. Try again.'));
    expect(button(view, /^Sign in$/)).toBeUndefined();
    // one message at a time, and Cancel is not described by a line that is gone
    expect(view.textContent).not.toMatch(/finish.*browser/i);
    expect(button(view, /^Cancel$/)?.hasAttribute('aria-describedby')).toBe(false);

    cancelCallFails = false;
    await cancel.click();
    await vi.waitFor(() => expect(button(view, /^Sign in$/)?.disabled).toBe(false));
    expect(alertText(view)).toBe('');
  });
});

describe('a sign-in that failed', () => {
  it("announces main's message, and the next try clears it", async () => {
    const view = await waitingScreen();
    answerSignIn!({ success: false, cancelled: false, error: 'The sign-in server is silent.' });
    await vi.waitFor(() => expect(alertText(view)).toBe('The sign-in server is silent.'));
    expect(document.activeElement).toBe(button(view, /^Sign in$/));
    // the alert may go unheard while the person is still in the browser; the button says it again
    const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
    await expect.element(signIn).toHaveAccessibleDescription('The sign-in server is silent.');

    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await vi.waitFor(() => expect(alertText(view)).toBe(''));
  });

  it("does not blame the internet, or show Electron's text, when the call itself fails", async () => {
    const view = await waitingScreen();
    failSignIn!(new Error("Error invoking remote method 'account.signIn': Error: boom"));
    await vi.waitFor(() => expect(alertText(view)).toMatch(/sign-in failed/i));
    expect(alertText(view)).not.toMatch(/internet|remote method|boom/i);
  });
});

it('Settings says why a sign-in failed, and nothing about one that was cancelled', async () => {
  const view = mount(<AccountTab />);
  mount(<Toaster />);
  const toasts = () =>
    [...document.querySelectorAll('[data-sonner-toast]')].map((toast) => toast.textContent);
  const signIn = async (answer: Answer) => {
    answerSignIn = null;
    await vi.waitFor(() => expect(button(view, /^sign in/i)?.disabled).toBe(false));
    button(view, /^sign in/i)!.click();
    await vi.waitFor(() => expect(answerSignIn).not.toBeNull());
    answerSignIn!(answer);
    await vi.waitFor(() => expect(button(view, /^sign in/i)?.disabled).toBe(false));
  };
  // The cancel comes first: a toast of its own would stand beside the failure's.
  await signIn(cancelled);
  await signIn({ success: false, cancelled: false, error: 'The sign-in server is silent.' });
  await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('Sign in failed')]));
  expect(view.textContent).toContain('The sign-in server is silent.');

  await signIn(cancelled);
  expect(view.textContent).not.toMatch(/silent|failed|cancelled/i);
});
