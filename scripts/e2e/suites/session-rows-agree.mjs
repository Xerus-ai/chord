/**
 * A work item's sessions read the same everywhere at once (devstation-tv8n.135), in the real built
 * app: the centre's tab strip, the rail's Work item map and the sidebar. The strip used to keep its
 * own copy and the rail to poll every 5 s, so they could disagree.
 *
 *   1. A terminal started from outside the view, as an agent's tool would, gets its tab and its
 *      rail row without a click.
 *   2. Open on a lane with nothing running starts a terminal there, in all three places.
 *   3. Closing its tab ends it: the rail says "ended" and the sidebar drops it, at once.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/session-rows-agree.mjs
 *
 * Plain shells, so no agent runs. Uses a scratch repository under the OS temp folder; its work item
 * is deleted in the app at the end. The pictures show the tab strip and the rail's map, without the
 * account or the terminal's own text. Screenshots: <e2e out>/screenshots/session-rows-agree-*.png.
 */
// e2e-proves: src/renderer/lib/hooks/use-agent-sessions.ts, src/renderer/main.tsx
// e2e-proves: src/renderer/features/work-list/use-work-item-sessions.ts
// e2e-proves: src/renderer/features/work-list/local-work-item-view.tsx
// e2e-proves: src/renderer/features/right-rail/work-item/panel.tsx
// e2e-proves: src/renderer/features/right-rail/use-focused-worktree.ts
// e2e-proves: src/renderer/features/app-sidebar/use-lane-actions.ts
// e2e-proves: src/renderer/features/app-sidebar/use-sidebar-summaries.ts
// e2e-proves: src/main/core/agent-sessions/announce-sessions-changed.ts
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { createScratchRepo, createWorkItem } from '../lib/history/history-chat.mjs';
import { assertServerHealthy, launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';

/** Well under the 5 s the rail used to poll at. */
const AT_ONCE_MS = 2_000;

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `session-rows-agree-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

/** Milliseconds until `holds`, or null when it does not within 10 s. */
async function timeUntil(holds) {
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    if (await holds()) return Date.now() - start;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

const tabs = (page) => page.getByRole('tab').filter({ has: page.getByLabel(/^Close terminal/) });
const mapSection = (page) => page.getByRole('button', { name: /^Worktrees/ });
/** The rail's rows that say `word`; a session that is over also says how long ago. */
const railRows = (page, word) =>
  page
    .locator('.list-card button')
    .filter({ hasText: new RegExp(`${word}(now|\\d+\\w+)?$`) })
    .filter({ visible: true });
/** The sessions listed under a lane in the sidebar's open card. */
const sidebarRows = (page) => page.locator('[data-session-row]');

async function takePictures(page, name) {
  const strip = await page.getByRole('button', { name: 'New session', exact: true }).boundingBox();
  const map = await mapSection(page).boundingBox();
  const tickets = await page.getByRole('button', { name: /^Tickets/ }).boundingBox();
  if (!strip || !map || !tickets) throw new Error('the strip or the rail is not shown');
  const rail = await page.getByRole('tab', { name: 'Work item' }).boundingBox();
  const left = (await tabs(page).first().boundingBox()).x;
  await page.screenshot({
    path: shot(`${name}-strip`),
    clip: { x: left, y: strip.y - 8, width: rail.x - left - 24, height: strip.height + 16 },
  });
  await page.screenshot({
    path: shot(`${name}-rail`),
    clip: { x: rail.x - 8, y: map.y, width: map.width, height: tickets.y - map.y },
  });
}

const describeTimes = (times) =>
  Object.entries(times)
    .map(([where, ms]) => `${where} ${ms === null ? 'never' : `after ${ms} ms`}`)
    .join(', ');
const allAtOnce = (times) => Object.values(times).every((ms) => ms !== null && ms < AT_ONCE_MS);

/** How long each place takes to show `tabCount` tabs, `live` running rows and as many in the sidebar. */
async function timeAgreement(page, tabCount, live) {
  const [strip, rail, sidebar] = await Promise.all([
    timeUntil(async () => (await tabs(page).count()) === tabCount),
    timeUntil(async () => (await railRows(page, 'live').count()) === live),
    timeUntil(async () => (await sidebarRows(page).count()) === live),
  ]);
  return { strip, rail, sidebar };
}

async function checkStartedElsewhere(account, page, workItemId) {
  const { shells } = await account.call('terminalShells.list');
  await account.call('agentSessions.createShellTerminal', { workItemId, shell: shells[0].id });
  const times = await timeAgreement(page, 1, 1);
  await takePictures(page, 'started-elsewhere');
  verdict(
    'a terminal started elsewhere shows in the strip, the rail and the sidebar at once',
    allAtOnce(times),
    describeTimes(times)
  );
}

async function checkOpenLane(page, laneId) {
  const before = await tabs(page).count();
  const row = page.locator(`[data-lane-row="${laneId}"]`);
  await row.hover();
  await row.getByRole('button', { name: 'Branch actions' }).click();
  await page.getByRole('menuitem', { name: 'Open', exact: true }).click();
  const times = await timeAgreement(page, before + 1, 2);
  await takePictures(page, 'opened-lane');
  const focused = await row.getAttribute('data-focused');
  verdict(
    'Open on an empty lane starts its terminal in all three',
    allAtOnce(times) && focused === 'true',
    `${describeTimes(times)}, lane focused: ${focused}`
  );
}

async function checkClose(page) {
  const before = await tabs(page).count();
  const active = tabs(page).and(page.locator('[aria-selected="true"]'));
  await active.hover();
  await active.getByLabel(/^Close terminal/).click();
  const times = await timeAgreement(page, before - 1, 1);
  const ended = await timeUntil(async () => (await railRows(page, 'ended').count()) === 1);
  await takePictures(page, 'closed');
  verdict(
    'closing its tab ends it in all three, and the rail says ended',
    allAtOnce({ ...times, ended }),
    describeTimes({ ...times, ended })
  );
}

async function main() {
  await assertServerHealthy();
  const { scratch, root } = createScratchRepo('chord-session-rows-agree-');
  const account = await launchAccount({ seedProfile: 'chord-p1-smoke', label: 'session-rows' });
  const { page } = account.instance;
  let workItem = null;
  try {
    const { repo } = await account.call('repos.create', { path: root, alias: 'session-rows' });
    ({ workItem } = await createWorkItem(account, repo.id, `Two terminals ${Date.now()}`));
    await account.call('worktrees.create', { workItemId: workItem.id, title: 'second lane' });
    const { worktrees } = await account.call('worktrees.list', workItem.id);
    const second = worktrees.find((w) => !w.isPrimary);
    await page.getByText(workItem.name, { exact: true }).first().click();
    await page.locator(`[data-lane-row="${second.id}"]`).waitFor({ timeout: 30_000 });
    await mapSection(page).waitFor({ timeout: 15_000 });

    await checkStartedElsewhere(account, page, workItem.id);
    await checkOpenLane(page, second.id);
    await checkClose(page);
  } catch (error) {
    // What the user was looking at when a check could not go on.
    await page.screenshot({ path: shot('failure') });
    throw error;
  } finally {
    if (workItem) {
      await account.call('workItems.remove', workItem.id);
      await waitFor(
        async () => (await account.api('GET', `/work-items/${workItem.id}`)).status === 404,
        60_000,
        'the cloud to drop the run’s work item'
      );
    }
    await account.close();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
