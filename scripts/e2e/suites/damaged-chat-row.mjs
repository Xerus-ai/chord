/**
 * Chat rows whose stored details cannot be read, as another client could send them, in the real
 * built app (devstation-tv8n.150). One damaged row used to blank the whole chat:
 *
 *   1. A chat that is only read now (its agent ran in a terminal, so replies are plain rows) holds
 *      a damaged tool call, pull request and artifact between readable messages. Each damaged row
 *      says so in its place, and the messages around it show.
 *   2. A chat of an agent Chord runs, with a damaged agent row and a damaged row of a person: the
 *      messages show, and only the person's row says it could not be read, since a thread leaves
 *      out agent rows.
 *
 * The rows are written into the run's own throw-away profile between two launches. The work item is
 * deleted in the app at the end. The pictures show the open chat only.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/damaged-chat-row.mjs
 *
 * Screenshots: <e2e out>/screenshots/damaged-chat-row-NN-*.png.
 */
// e2e-proves: src/renderer/features/work-list/chat-message-transform.ts
// e2e-proves: src/renderer/features/work-list/chat-row-metadata.ts
// e2e-proves: src/renderer/features/work-list/transcript-rows.ts
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { createScratchRepo, createWorkItem } from '../lib/history/history-chat.mjs';
import { assertServerHealthy, launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';

const SEED = 'chord-p1-smoke';
const NOTICE = /^This message could not be read/;

const READ_ONLY_CHAT = [
  ['human', 'text', 'Why does the login page reload twice?', {}],
  ['agent', 'tool_call', 'Read login.ts', { callId: 'c1', content: 'oops' }],
  ['agent', 'text', 'The form posts and the router navigates.', {}],
  ['agent', 'pull_request', '', {}],
  ['agent', 'artifact', '', {}],
  ['human', 'text', 'Thanks, drop the second one.', {}],
];
const READ_ONLY_TITLE = 'Login reloads twice';
const THREAD_TITLE = 'Test the login form';
const THREAD = [
  ['human', 'text', 'Add a test for the login form.', {}],
  ['agent', 'tool_call', 'Write login.test.ts', { callId: 'c2', content: 'oops' }],
  ['human', 'pull_request', '', {}],
  ['human', 'text', 'Then open a pull request.', {}],
];

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `damaged-chat-row-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

/** Two chats of the item, with their rows. */
function writeChats(profileDir, workItemId, lane) {
  const db = new DatabaseSync(join(profileDir, 'chord.db'));
  const then = Math.floor(Date.now() / 1000) - 3600;
  try {
    const session = db.prepare(
      `INSERT INTO agent_sessions
         (id, work_item_id, kind, agent_provider_id, communication, title, external_session_id, cwd, status, worktree_id, created_at, last_active_at)
       VALUES (?, ?, 'chat', ?, ?, ?, ?, ?, 'suspended', ?, ?, ?)`
    );
    const message = db.prepare(
      `INSERT INTO chat_messages
         (id, work_item_id, session_id, sender_type, sender_name, content, message_type, metadata, synced_at, created_at, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const write = (provider, communication, title, rows) => {
      const id = randomUUID();
      session.run(
        id,
        workItemId,
        provider,
        communication,
        title,
        randomUUID(),
        lane.path,
        lane.id,
        then,
        then
      );
      rows.forEach(([sender, type, content, metadata], index) => {
        const at = then + index * 5;
        const name = sender === 'human' ? 'You' : 'Agent';
        const stored = JSON.stringify(metadata);
        message.run(
          randomUUID(),
          workItemId,
          id,
          sender,
          name,
          content,
          type,
          stored,
          at,
          at,
          at * 1000
        );
      });
    };
    write('gemini', 'pty', READ_ONLY_TITLE, READ_ONLY_CHAT);
    write('claude', 'acp', THREAD_TITLE, THREAD);
  } finally {
    db.close();
  }
}

/** Opens the chat and checks what it shows; `notices` is how many damaged rows it owns up to. */
async function checkChat(page, title, { what, rows, notices, picture }) {
  // Its row in the rail's Work item map, where a person finds an ended chat too.
  await page.getByRole('button', { name: title }).filter({ hasText: 'msgs' }).click();
  const thread = page.getByTestId('chat-thread').filter({ visible: true });
  const said = rows.filter(([, type]) => type === 'text').map(([, , content]) => content);
  await thread
    .getByText(said[0])
    .waitFor({ timeout: 15_000 })
    .catch(() => {});
  await page.waitForTimeout(500);

  // The open chat with its title and tabs: the rails beside it name the account.
  const strip = await page.getByRole('button', { name: 'New session', exact: true }).boundingBox();
  const box = (await thread.count()) > 0 ? await thread.boundingBox() : null;
  if (box && strip) {
    const clip = { x: box.x, y: 0, width: box.width, height: box.y + box.height };
    await page.screenshot({ path: shot(picture), clip });
  } else {
    await page.screenshot({ path: shot(`${picture}-no-chat`) });
  }

  const shown = [];
  for (const text of said) if (await thread.getByText(text).isVisible()) shown.push(text);
  verdict(
    `${what}: every readable message shows`,
    shown.length === said.length,
    `${shown.length} of ${said.length}`
  );
  const seen = await thread.getByRole('alert').filter({ hasText: NOTICE }).count();
  verdict(`${what}: ${notices} damaged row(s) say so`, seen === notices, `${seen} shown`);
  const text = (await thread.count()) > 0 ? await thread.innerText() : '';
  verdict(`${what}: no card with missing details`, !/undefined/.test(text), 'no "undefined"');
}

async function main() {
  await assertServerHealthy();
  const { scratch, root } = createScratchRepo('chord-damaged-row-');
  let account = await launchAccount({ seedProfile: SEED, label: 'damaged-row' });
  let item = null;
  try {
    const { repo } = await account.call('repos.create', { path: root, alias: 'damaged-row' });
    const made = await createWorkItem(account, repo.id, `Fix the login ${Date.now()}`);
    item = made.workItem;
    const { profileDir } = account.instance;
    await account.close({ keepProfile: true });
    writeChats(profileDir, item.id, made.primary);

    account = await launchAccount({
      seedProfile: SEED,
      label: 'damaged-row',
      reopenProfile: basename(profileDir),
    });
    const { page } = account.instance;
    try {
      await page.getByText(item.name, { exact: true }).first().click();
      await checkChat(page, READ_ONLY_TITLE, {
        what: 'a chat only read now',
        rows: READ_ONLY_CHAT,
        notices: 3,
        picture: 'read-only-chat',
      });
      await checkChat(page, THREAD_TITLE, {
        what: 'a chat of a running agent',
        rows: THREAD,
        notices: 1,
        picture: 'thread',
      });
    } catch (error) {
      // What the user was looking at when a check could not go on.
      await page.screenshot({ path: shot('failure') });
      throw error;
    }
  } finally {
    if (item) {
      await account.call('workItems.remove', item.id);
      await waitFor(
        async () => (await account.api('GET', `/work-items/${item.id}`)).status === 404,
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
