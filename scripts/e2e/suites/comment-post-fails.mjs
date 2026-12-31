/**
 * A comment that cannot be posted, in the real built app (devstation-tv8n.190). The text used to be
 * cleared from its box at once, stored or not:
 *
 *   1. With the app offline, Post on a file comment says it failed and leaves the text in the box.
 *   2. Back online, the same Post stores it: it is listed, once, and the box is empty.
 *   3. The same for a comment on an element picked in the page: its box stays on that element with
 *      its text, and closes once the comment is stored.
 *   4. Offline again, a reply that fails keeps its box open with its text, also when a comment
 *      from another device has the app read the comments again; Reply then stores it and closes
 *      the box.
 *
 * Runs on a throw-away work item and repo it creates and removes. The app's window is taken
 * offline as a lost connection would; nothing answers in the server's place.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/comment-post-fails.mjs
 *
 * Screenshots: <e2e out>/screenshots/comment-post-fails-NN-*.png.
 */
// e2e-proves: src/renderer/features/artifacts/comments-card.tsx, src/renderer/features/artifacts/comment-thread.tsx
// e2e-proves: src/renderer/features/artifacts/mention-textarea.tsx, src/renderer/features/artifacts/use-comment-post.ts
// e2e-proves: src/renderer/features/artifacts/use-artifact-workspace-comments.ts
// e2e-proves: src/renderer/features/artifacts/use-workspace-comment-handlers.ts
// e2e-proves: src/renderer/features/artifacts/ask-agent-popover.tsx
// e2e-proves: src/renderer/features/artifacts/page/page-pick.tsx, src/renderer/features/artifacts/page/picked-element-card.tsx
// e2e-proves: src/renderer/features/artifacts/page/artifact-page-view.tsx
// e2e-needs: neon
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import {
  createScratchRepo,
  deleteWorkItemFromCloud,
  removeScratchRepo,
} from '../lib/run-scratch.mjs';
import { launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';

const PAGE = 'pricing.html';
const COMMENT = 'The total leaves out the tax.';
const ELEMENT_COMMENT = 'Say that this is per seat.';
const REPLY = 'Tax is added at checkout, say so here.';
const OTHER = 'The heading needs a currency.';

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `comment-post-fails-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}
const shows = (locator, timeout = 15_000) =>
  locator.waitFor({ timeout }).then(
    () => true,
    () => false
  );

/** A work item on the page's repo, the page published and known to the cloud. */
async function publishPage(account, repoPath, name) {
  const { call } = account;
  const { item } = await call('workItems.create', { name, repoPath });
  let ready = null;
  await waitFor(
    async () => {
      ready = (await call('workItems.getAll')).items.find((w) => w.id === item.id);
      return ready?.provisionStatus === 'ready';
    },
    120_000,
    'the work item to be checked out'
  );
  const { artifact } = await call('artifacts.create', {
    workItemId: item.id,
    filePath: join(ready.repoPath, PAGE),
    name: PAGE,
  });
  let cloudId = null;
  await waitFor(
    async () => (cloudId = (await call('artifacts.get', artifact.id)).artifact.cloudId),
    60_000,
    'the page in the cloud'
  );
  return { id: item.id, cloudId };
}

async function openComments(page, itemName) {
  await page.getByText(itemName, { exact: true }).first().click();
  await page.getByRole('tab', { name: 'Files' }).click();
  await page.locator(`button[title="${PAGE}"]:visible`).first().click();
  await page.getByTestId('file-bar').locator('button[title="Comments"]').first().click();
  const card = page.getByTestId('comments-card');
  await card.getByText('No comments yet').waitFor({ timeout: 30_000 });
  return card;
}

async function checkComment(page, card) {
  const context = page.context();
  const box = card.getByRole('textbox');
  const post = card.getByRole('button', { name: 'Post', exact: true });
  const failure = page.getByText(/^Adding comment failed/).first();

  await context.setOffline(true);
  await box.fill(COMMENT);
  await post.click();
  const said = await shows(failure);
  await page.waitForTimeout(500);
  await card.screenshot({ path: shot('comment-kept') });
  await page.screenshot({ path: shot('comment-failed-window') });
  verdict('a comment that cannot be posted says so', said, said ? 'toast shown' : 'no toast');
  const kept = await box.inputValue();
  verdict('its text stays in the box', kept === COMMENT, `box: "${kept}"`);

  await context.setOffline(false);
  if (kept !== COMMENT) await box.fill(COMMENT);
  await post.click();
  const row = card.locator('[data-comment-thread]');
  await shows(row.first());
  await page.waitForTimeout(500);
  const left = await box.inputValue();
  verdict(
    'back online Post stores it once and empties the box',
    (await row.count()) === 1 && left === '',
    `${await row.count()} listed, box: "${left}"`
  );
}

async function checkElementComment(page, card) {
  const context = page.context();
  await page.frameLocator('iframe[src^="chord-artifact://"]').first().locator('p').first().click();
  const picked = page.getByTestId('ask-agent-card');
  await picked.waitFor({ timeout: 15_000 });
  const box = picked.getByRole('textbox');
  const send = picked.getByRole('button', { name: 'Comment', exact: true });
  await box.fill(ELEMENT_COMMENT);
  await context.setOffline(true);
  await send.click();
  await page.waitForTimeout(1_500);
  const open = await picked.isVisible();
  if (open) await picked.screenshot({ path: shot('element-comment-kept') });
  await page.screenshot({ path: shot('element-comment-failed-window') });
  await context.setOffline(false);
  verdict(
    'a comment on a picked element that cannot be posted keeps its box and text',
    open && (await box.inputValue()) === ELEMENT_COMMENT,
    open ? `box: "${await box.inputValue()}"` : 'the box closed'
  );
  if (!open) return;
  await send.click();
  const closed = await picked.waitFor({ state: 'detached', timeout: 15_000 }).then(
    () => true,
    () => false
  );
  const stored = await shows(card.getByText(ELEMENT_COMMENT));
  verdict('back online it is stored and its box closes', closed && stored, `closed: ${closed}`);
}

async function checkReply(account, card, artifactPath) {
  const { page } = account.instance;
  const context = page.context();
  await card.locator('[data-comment-thread]').first().click();
  await card.getByRole('button', { name: 'Reply', exact: true }).first().click();
  const box = card.getByPlaceholder('Reply…');
  const send = card.getByRole('button', { name: 'Reply', exact: true }).last();
  await box.fill(REPLY);
  await context.setOffline(true);
  await send.click();
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: shot('reply-failed-window') });
  const open = await box.isVisible();
  verdict(
    'a reply that cannot be posted keeps its box and text',
    open && (await box.inputValue()) === REPLY,
    open ? `box: "${await box.inputValue()}"` : 'the box closed'
  );
  if (!open) return context.setOffline(false);

  await context.setOffline(false);
  const { status } = await account.api('POST', `${artifactPath}/comments`, { body: OTHER });
  if (status !== 201) throw new Error(`the other device's comment answered ${status}`);
  const read = await shows(card.getByText(OTHER));
  verdict(
    'it is still there once the comments were read again',
    read && (await box.isVisible()) && (await box.inputValue()) === REPLY,
    read ? 'the other comment is listed beside it' : 'the other comment never showed'
  );
  await send.click();
  const closed = await box.waitFor({ state: 'detached', timeout: 15_000 }).then(
    () => true,
    () => false
  );
  const stored = await shows(card.getByText(REPLY));
  await page.screenshot({ path: shot('reply-stored-window') });
  verdict('Reply then stores it and closes the box', closed && stored, `closed: ${closed}`);
}

async function main() {
  const name = `Check the pricing page ${Date.now()}`;
  const repo = createScratchRepo('comment-post-fails', {
    [PAGE]: '<!doctype html><html><body><h1>Pricing</h1><p>Total: 20</p></body></html>\n',
  });
  const account = await launchAccount({
    seedProfile: 'chord-p1-smoke',
    label: 'comment-post-fails',
  });
  const { page, rpc } = account.instance;
  let id = null;
  try {
    const published = await publishPage(account, repo, name);
    id = published.id;
    const { cloudId } = published;
    const card = await openComments(page, name);
    await checkComment(page, card);
    await checkElementComment(page, card);
    await checkReply(account, card, `/work-items/${id}/artifacts/${cloudId}`);
  } catch (error) {
    // What the user was looking at when a check could not go on.
    await page.screenshot({ path: shot('failure') });
    throw error;
  } finally {
    await page.context().setOffline(false);
    if (id) {
      await rpc('workItems.remove', id);
      await deleteWorkItemFromCloud(rpc, id);
    }
    await account.close();
    removeScratchRepo(repo);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
