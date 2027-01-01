/**
 * Live check of devstation-tv8n.215 through the real UI with the user's own Claude login: a chat's
 * tab shows its working dot during a turn, and no longer once the agent was stopped while Settings,
 * which replaces the sessions rail, was open.
 *
 *   CHORD_E2E_APP_DIR=.e2e-app-live-status node scripts/e2e/suites/live-agent-status.mjs
 *
 * Needs the sync server and a signed-in seed profile (CHORD_E2E_PROFILE, default chord-p1-smoke).
 * Uses a scratch repository under the OS temp folder; its work item is deleted in the app at the
 * end. The pictures show the open chat with its tabs. Screenshots:
 * <e2e out>/screenshots/live-agent-status-*.png.
 */
// e2e-proves: src/renderer/App.tsx, src/renderer/features/app-sidebar/live-agent-status-feed.ts
// e2e-proves: src/renderer/features/app-sidebar/live-agent-status-host.tsx
// e2e-proves: src/renderer/features/app-sidebar/live-worktree-status-reducer.ts
// e2e-proves: src/renderer/features/app-sidebar/live-worktree-status-store.ts
// e2e-proves: src/renderer/features/app-sidebar/use-sidebar-summaries.ts
// e2e-proves: src/renderer/features/app-sidebar/app-sidebar.tsx
// e2e-proves: src/main/core/agent-sessions/live-session-status.ts
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import {
  createScratchRepo,
  createWorkItem,
  openChat,
  waitForNewChat,
} from '../lib/history/history-chat.mjs';
import { assertServerHealthy, launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';

const SEED_PROFILE = process.env.CHORD_E2E_PROFILE ?? 'chord-p1-smoke';
/** Long enough to still be streaming once Settings is open. */
const LONG_TURN =
  'This is an automated test of Chord. Use no tools. Write the numbers from 1 to 2000 in words, one per line.';

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `live-agent-status-${String(++shotCount).padStart(2, '0')}-${name}.png`);

/** The open chat with its title and tabs: the rails beside it name the account. */
async function takeChatPicture(page, name) {
  const box = await page.getByTestId('chat-thread').filter({ visible: true }).boundingBox();
  if (!box) throw new Error('no chat is shown');
  const clip = { x: box.x, y: 0, width: box.width, height: box.y + box.height };
  await page.screenshot({ path: shot(name), clip });
}

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

await assertServerHealthy();
const { scratch, root } = createScratchRepo('chord-live-status-');
const account = await launchAccount({ seedProfile: SEED_PROFILE, label: 'live-agent-status' });
const { page } = account.instance;
/** The chat's own tab in the centre strip, the only one that ends a session. */
const chatTab = page.locator('[role="tab"]:has([aria-label^="End session"])');
const workingDots = () => chatTab.locator('.bg-status-ok').count();
const isInTurn = async (chat) => {
  const { turns } = await account.call('chatMessages.getTimelineTurns', {
    workItemId: workItem.id,
    sessionId: chat.id,
  });
  return turns.some((turn) => turn.status !== 'complete');
};
let workItem = null;
try {
  const { repo } = await account.call('repos.create', { path: root, alias: 'live-agent-status' });
  ({ workItem } = await createWorkItem(account, repo.id, `Chord e2e live status ${Date.now()}`));
  await account.call('chatMessages.sendToAgent', {
    workItemId: workItem.id,
    content: LONG_TURN,
    agentProviderId: 'claude',
  });
  const chat = await waitForNewChat(account, workItem.id, [], 'the chat to start');
  await openChat(page, workItem.name, chat.id);
  await waitFor(async () => (await workingDots()) === 1, 60_000, 'the tab to show a working agent');
  await takeChatPicture(page, 'working');

  await page.getByTitle('Settings', { exact: true }).click();
  await page.getByRole('button', { name: 'Back to app' }).waitFor({ timeout: 15_000 });
  verdict(
    'the agent is still working when Settings is open',
    await isInTurn(chat),
    'its turn is in flight'
  );
  await account.call('chatMessages.stopAgent', workItem.id, { sessionId: chat.id });
  await waitFor(async () => !(await isInTurn(chat)), 15_000, 'the turn to end');
  await page.screenshot({ path: shot('settings') });

  await page.getByRole('button', { name: 'Back to app' }).click();
  await chatTab.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1000);
  const dots = await workingDots();
  await takeChatPicture(page, 'returned');
  verdict(
    'back from Settings the stopped agent’s tab is idle',
    dots === 0,
    `${dots} working dot(s)`
  );
} catch (error) {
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

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) process.exitCode = 1;
