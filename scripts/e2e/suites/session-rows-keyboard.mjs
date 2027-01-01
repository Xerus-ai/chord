/* global document -- page.evaluate callbacks run inside the app window */
/**
 * The left rail's live session rows by keyboard, in the real built app (devstation-tv8n.270). One
 * work item has a live chat in each of its two lanes, another is the open one; from the group's
 * header on, only keys are pressed:
 *
 *   1. The first item's row is expanded, and Tab reaches the second lane's session under it.
 *   2. Enter opens that session: its item opens on that lane, and focus stays on the session, in
 *      the card that opened, with no preview over it.
 *   3. In the open card, Shift+Tab reaches the other lane's session and Space opens it.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/session-rows-keyboard.mjs
 *
 * A chat is live from its first message, so each gets one short turn of a real Claude. Uses a
 * scratch repository under the OS temp folder. Both work items are deleted in the app at the end,
 * and the suite waits until the cloud no longer has them. The pictures are cropped to the run's own
 * group and the open chat, without the account or its other work items.
 * Screenshots: <e2e out>/screenshots/session-rows-keyboard-NN-*.png.
 */
// e2e-proves: src/renderer/features/app-sidebar/**
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { runTurn } from '../lib/history/history-chat.mjs';
import { assertServerHealthy, launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';

const REPO = 'session-rows';
/** More tab stops than the group has. */
const MAX_TABS = 40;
/** Twice the delay after which a focused row's preview shows. */
const PREVIEW_WAIT_MS = 600;

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `session-rows-keyboard-${String(++shotCount).padStart(2, '0')}-${name}.png`);

/** The window from its top left to the right rail, down to the end of the run's own group. */
async function takePicture(page, name) {
  const rail = await page.getByRole('tab', { name: 'Work item' }).boundingBox();
  const headers = page.locator('[data-sidebar-group-header]');
  const next = (await headers.count()) > 1 ? await headers.nth(1).boundingBox() : null;
  if (!rail) throw new Error('the right rail is not shown');
  const clip = { x: 0, y: 0, width: rail.x - 16, height: (next?.y ?? 480) - 8 };
  await page.screenshot({ path: shot(name), clip });
}

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });

function createScratchRepo() {
  const root = mkdtempSync(join(tmpdir(), 'chord-session-rows-'));
  const repo = join(root, REPO);
  git(root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 'e2e@chord.invalid');
  git(repo, 'config', 'user.name', 'Chord e2e');
  writeFileSync(join(repo, 'README.md'), '# session rows\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-q', '-m', 'readme');
  return { root, repo };
}

async function createItem(account, name, repoId) {
  const { item } = await account.call('workItems.create', { name, repoId });
  await waitFor(
    async () => {
      const { items } = await account.call('workItems.getAll');
      return items.find((w) => w.id === item.id)?.provisionStatus === 'ready';
    },
    120_000,
    `${name} to be checked out`
  );
  return item;
}

const laneRow = (page, laneId) => page.locator(`[data-lane-row="${laneId}"]`);

const isFocusedLane = async (page, laneId) =>
  (await laneRow(page, laneId).getAttribute('data-focused')) === 'true';

/** A chat in the lane, live since its one turn. */
async function startChat(account, workItemId, worktreeId, title) {
  const { session } = await account.call('agentSessions.create', {
    workItemId,
    worktreeId,
    title,
    kind: 'chat',
    agentProviderId: 'claude',
    communication: 'acp',
  });
  await runTurn(
    account,
    { workItemId, sessionId: session.id, providerId: 'claude' },
    'Reply with only OK.'
  );
  return session;
}

/** What has focus: its name, the lane whose session row it is, and the session it is marked with. */
const readFocus = (page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    const isSessionRow =
      focused?.tagName === 'BUTTON' &&
      focused.querySelector('span[title]') !== null &&
      focused.closest('[data-lane-row]') === null;
    const block = isSessionRow ? focused.closest('div:has(> [data-lane-row])') : null;
    return {
      name: focused?.getAttribute('aria-label') ?? focused?.textContent?.trim() ?? '',
      sessionOfLane:
        block?.querySelector(':scope > [data-lane-row]')?.getAttribute('data-lane-row') ?? null,
      openCardSession: focused?.getAttribute('data-session-row') ?? null,
    };
  });

/** Presses `key` until `isThere` holds of what is focused. Null when it never does. */
async function pressUntil(page, key, isThere) {
  const passed = [];
  for (let step = 0; step < MAX_TABS; step += 1) {
    await page.keyboard.press(key);
    const focus = await readFocus(page);
    if (isThere(focus)) return focus;
    passed.push(focus.name);
  }
  console.log(`${key} went by: ${passed.join(' | ')}`);
  return null;
}

async function checkKeyboard(page, { quiet, first, second, firstSession, secondSession }) {
  await page
    .locator('[data-sidebar-group-header]')
    .getByRole('button', { name: REPO, exact: true })
    .focus();
  const chevron = await pressUntil(page, 'Tab', (f) => f.name === `Details of ${quiet.name}`);
  if (!chevron) throw new Error('Tab never reached the row’s chevron');
  await page.keyboard.press('Enter');
  await laneRow(page, second.id).waitFor({ timeout: 15_000 });

  const under = await pressUntil(page, 'Tab', (f) => f.sessionOfLane === second.id);
  await takePicture(page, 'focused-under-the-expanded-row');
  verdict(
    'Tab reaches a live session under an expanded row',
    under !== null,
    under ? `named "${under.name}"` : 'no session row took focus'
  );
  if (!under) return;

  await page.keyboard.press('Enter');
  await waitFor(() => isFocusedLane(page, second.id), 15_000, 'the session’s lane').catch(() => {});
  verdict(
    'Enter opens the session: its item is open on that session’s lane',
    (await isFocusedLane(page, second.id)) && !(await isFocusedLane(page, first.id)),
    `second lane focused: ${await isFocusedLane(page, second.id)}`
  );
  await page.waitForTimeout(PREVIEW_WAIT_MS);
  const kept = await readFocus(page);
  await takePicture(page, 'opened-with-enter');
  verdict(
    'focus stays on that session, in the card that opened',
    kept.openCardSession === secondSession.id,
    `focused "${kept.name}"`
  );
  const previews = await page.locator('[data-slot="hover-card-content"]').count();
  verdict('no preview covers the session just opened', previews === 0, `${previews} shown`);

  const other = await pressUntil(page, 'Shift+Tab', (f) => f.openCardSession === firstSession.id);
  await takePicture(page, 'focused-in-the-open-card');
  verdict(
    'Shift+Tab reaches the other session in the open card',
    other !== null,
    other ? `named "${other.name}"` : 'it never took focus'
  );
  if (!other) return;
  await page.keyboard.press('Space');
  await waitFor(() => isFocusedLane(page, first.id), 15_000, 'the other lane').catch(() => {});
  await page.waitForTimeout(PREVIEW_WAIT_MS);
  await takePicture(page, 'opened-with-space');
  verdict(
    'Space opens it',
    (await isFocusedLane(page, first.id)) && !(await isFocusedLane(page, second.id)),
    `first lane focused: ${await isFocusedLane(page, first.id)}`
  );
}

async function main() {
  await assertServerHealthy();
  const scratch = createScratchRepo();
  const account = await launchAccount({ seedProfile: 'chord-p1-smoke', label: 'session-rows' });
  const { page } = account.instance;
  const made = [];
  try {
    const { repo } = await account.call('repos.create', { path: scratch.repo, alias: REPO });
    const quiet = await createItem(account, `Fix the login form ${Date.now()}`, repo.id);
    made.push(quiet.id);
    await account.call('worktrees.create', { workItemId: quiet.id, title: 'second lane' });
    const open = await createItem(account, `Rename the parser ${Date.now()}`, repo.id);
    made.push(open.id);

    const { worktrees } = await account.call('worktrees.list', quiet.id);
    const first = worktrees.find((w) => w.isPrimary);
    const second = worktrees.find((w) => !w.isPrimary);
    await page.getByText(quiet.name, { exact: true }).first().click();
    await laneRow(page, second.id).waitFor({ timeout: 30_000 });
    const secondSession = await startChat(account, quiet.id, second.id, 'Write the login tests');
    const firstSession = await startChat(account, quiet.id, first.id, 'Find the cause');

    await page.getByText(open.name, { exact: true }).first().click();
    await laneRow(page, first.id).waitFor({ state: 'detached', timeout: 15_000 });
    // Off the rail, so no preview is there because of the pointer.
    await page.mouse.move(700, 400);
    await checkKeyboard(page, { quiet, first, second, firstSession, secondSession });
  } catch (error) {
    // What the user was looking at when a check could not go on.
    await page.screenshot({ path: shot('failure') });
    throw error;
  } finally {
    for (const id of made) {
      await account.call('workItems.remove', id);
      await waitFor(
        async () => (await account.api('GET', `/work-items/${id}`)).status === 404,
        60_000,
        'the cloud to drop the run’s work item'
      );
    }
    await account.close();
    rmSync(scratch.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
