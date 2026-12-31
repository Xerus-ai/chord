/* global window, document, getComputedStyle -- page.evaluate and waitForFunction callbacks run inside the app window */
/**
 * Live check of the wait on the sign-in screen, in the real app on a fresh, signed-out profile:
 *   - Sign in says to finish in the browser and offers Cancel; Cancel restores Sign in with no
 *     error, main stops asking the sign-in server, and signing in again works;
 *   - with the sign-in server gone mid-wait, the screen says so within about ten seconds;
 *   - a wait nobody finished ends in plain words, without the vendor's name;
 *   - at the window's minimum size (700x500) the wait line and the error are inside the window.
 * CHORD_AUTH_SERVER_URL points at a local server that answers /auth/poll as the real one does
 * while the browser is not done. The app's own shell.openExternal is replaced after launch, so
 * no browser opens on this machine and nothing reaches WorkOS.
 *
 *   CHORD_E2E_APP_DIR=.e2e-app node scripts/e2e/suites/sign-in-wait.mjs
 *
 * Screenshots: <e2e out>/screenshots/sign-in-wait-NN-*.png.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { E2E_SHOTS_DIR, E2E_VIDEO_DIR, recordRunOnExit } from '../lib/experience/run-record.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `sign-in-wait-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

/** The sign-in and sync server: /health, and /auth/poll with no code yet. */
async function waitingServer() {
  const polls = [];
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/health') {
      res.end(JSON.stringify({ status: 'ok', min_desktop_version: '0.0.1' }));
      return;
    }
    if (req.url?.startsWith('/auth/poll?state=')) {
      polls.push(new URL(req.url, 'http://local').searchParams.get('state'));
      res.end(JSON.stringify({ code: null }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const close = () => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  };
  return { url: `http://127.0.0.1:${server.address().port}`, polls, close };
}

async function withSignInScreen(profilePrefix, env, check) {
  const appData = process.env.APPDATA;
  if (!appData) throw new Error('APPDATA is not set');
  const server = await waitingServer();
  const profile = `${profilePrefix}-${Date.now()}`;
  recordRunOnExit();
  const app = await electron.launch({
    executablePath: join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [resolve(process.env.CHORD_E2E_APP_DIR ?? ROOT), '--no-sandbox'],
    cwd: ROOT,
    timeout: 90_000,
    ...(process.env.CHORD_E2E_VIDEO
      ? { recordVideo: { dir: E2E_VIDEO_DIR, size: { width: 1280, height: 800 } } }
      : {}),
    env: {
      ...process.env,
      CHORD_PROFILE: profile,
      CHORD_DISABLE_PTY: '1',
      CHORD_CLOUD_API_URL: server.url,
      CHORD_AUTH_SERVER_URL: server.url,
      CHORD_FORCE_FRESH_LOGIN: '',
      ...env,
    },
  });
  try {
    await app.evaluate(({ shell }) => {
      globalThis.openedUrls = [];
      shell.openExternal = async (url) => {
        globalThis.openedUrls.push(url);
      };
    });
    const page = await app.firstWindow({ timeout: 90_000 });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('button')].some(
          (b) => b.textContent?.trim() === 'Sign in' && getComputedStyle(b).opacity === '1'
        ),
      null,
      { timeout: 60_000 }
    );
    try {
      await check({ app, page, server });
    } catch (error) {
      await page.screenshot({ path: shot('failure') });
      throw error;
    }
  } finally {
    await app.close();
    rmSync(join(appData, profile), { recursive: true, force: true });
    await server.close();
  }
}

const signIn = (page) => page.getByRole('button', { name: 'Sign in', exact: true });
const cancel = (page) => page.getByRole('button', { name: 'Cancel', exact: true });
const focusedText = (page) => page.evaluate(() => document.activeElement?.textContent?.trim());

/**
 * Sizes the window, which a fresh profile opens maximized. Leaving that state goes on after
 * `unmaximize` returns and puts the old size back, so the size is set until it holds.
 */
async function resizeWindow(app, page, width, height) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const [win] = BrowserWindow.getAllWindows();
        if (win.isMaximized()) win.unmaximize();
        win.setSize(w, h);
      },
      [width, height]
    );
    await page.waitForTimeout(500);
    const inner = await page.evaluate(() => window.innerWidth);
    if (Math.abs(inner - width) <= 20) return;
  }
  throw new Error(`the window did not take the size ${width}x${height}`);
}

/** True when the whole element is inside the window, without scrolling. */
const insideWindow = (locator) =>
  locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= window.innerHeight;
  });

async function main() {
  await withSignInScreen('chord-sign-in-wait', {}, async ({ app, page, server }) => {
    await page.screenshot({ path: shot('signed-out') });
    await signIn(page).click();
    const line = page.getByText(/finish.*browser/i);
    await line.waitFor({ timeout: 5_000 });
    await page.screenshot({ path: shot('waiting') });
    const opened = await app.evaluate(() => globalThis.openedUrls);
    verdict(
      'the wait says to finish in the browser, which was opened once',
      opened.length === 1 && opened[0].startsWith('https://'),
      await line.innerText()
    );
    verdict('Cancel has the focus', (await focusedText(page)) === 'Cancel', '');

    await cancel(page).click();
    await signIn(page).waitFor({ timeout: 2_000 });
    verdict(
      'Cancel restores a pressable, focused Sign in with no error',
      (await signIn(page).isEnabled()) &&
        (await focusedText(page)) === 'Sign in' &&
        (await page.getByRole('alert').count()) === 0,
      `focus on ${await focusedText(page)}`
    );
    const asked = server.polls.length;
    await page.waitForTimeout(3_500);
    verdict(
      'main stopped asking the sign-in server',
      server.polls.length === asked,
      `${asked} polls at the cancel, ${server.polls.length} after 3.5 s`
    );
    await page.screenshot({ path: shot('cancelled') });

    await signIn(page).click();
    await line.waitFor({ timeout: 5_000 });
    await page.waitForTimeout(2_000);
    verdict(
      'signing in again starts one new wait, with a state of its own',
      new Set(server.polls).size === 2 && server.polls.at(-1) !== server.polls[0],
      `${new Set(server.polls).size} states seen`
    );

    await resizeWindow(app, page, 700, 500);
    await page.screenshot({ path: shot('waiting-smallest-window') });
    verdict('at 700x500 the wait line is inside the window', await insideWindow(line), '');

    await server.close();
    const goneAt = Date.now();
    const alert = page.getByRole('alert');
    await alert.waitFor({ timeout: 20_000 });
    const waited = Date.now() - goneAt;
    await page.screenshot({ path: shot('unreachable-smallest-window') });
    verdict(
      'with the server gone the screen says so within about ten seconds',
      waited < 12_000 && /sign-in server/i.test(await alert.innerText()),
      `${waited} ms: ${await alert.innerText()}`
    );
    verdict('at 700x500 the error is inside the window', await insideWindow(alert), '');
    await resizeWindow(app, page, 1280, 800);
    await page.screenshot({ path: shot('unreachable') });
  });

  await withSignInScreen(
    'chord-sign-in-timeout',
    { CHORD_AUTH_TIMEOUT_MS: '3000' },
    async ({ page }) => {
      await signIn(page).click();
      const alert = page.getByRole('alert');
      await alert.waitFor({ timeout: 10_000 });
      await page.screenshot({ path: shot('timed-out') });
      const text = await alert.innerText();
      verdict(
        'a wait nobody finished says so without the vendor name',
        /browser/i.test(text) && !/workos/i.test(text),
        text
      );
    }
  );

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
