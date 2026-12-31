/**
 * An agent Chord no longer runs (Gemini), as a person who used it meets it
 * after the update, in the real built app:
 *
 *   1. A work item from before: made with Gemini, holding a Gemini chat with history and a Gemini
 *      terminal, in a profile whose default agent is Gemini.
 *   2. The old chat shows its history and says Gemini is no longer supported; it takes no message.
 *      Its tab still says Gemini.
 *   3. The old terminal says so too, instead of failing to connect.
 *   4. The + menu does not offer Gemini. Settings says what replaced the default, Keep settles it,
 *      and the agent list has no Gemini.
 *   5. A new work item gets Claude Code.
 *
 * The rows are written into the run's own throw-away profile between two launches, as the version
 * before the removal left them. The work item is deleted in the app at the end.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/retired-agent.mjs
 *
 * Screenshots: <e2e out>/screenshots/retired-agent-NN-*.png.
 */
// e2e-proves: src/shared/retired-agents.ts, src/main/core/settings/default-agent.ts
// e2e-proves: src/renderer/features/work-list/retired-agent-session.tsx, src/renderer/features/work-list/session-panel.tsx
// e2e-proves: src/renderer/features/work-list/session-strip-tab.tsx, src/renderer/features/work-list/transcript-rows.ts
// e2e-proves: src/renderer/features/right-rail/work-item/worktree-group.tsx
// e2e-proves: src/renderer/features/right-rail/work-item/session-row-presentation.ts
// e2e-proves: src/renderer/features/create-work-item/create-work-item-dialog.tsx
// e2e-proves: src/renderer/utils/agentConfig.ts, src/renderer/lib/providers/meta.ts
// e2e-proves: src/renderer/features/settings/components/DefaultAgentSettingsCard.tsx
// e2e-proves: src/renderer/features/settings/settings-cards.ts
// e2e-needs: neon
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { assertServerHealthy, launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';

const SEED = 'chord-p1-smoke';
mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `retired-agent-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });

function createScratchRepo() {
  const root = mkdtempSync(join(tmpdir(), 'chord-retired-agent-'));
  const repo = join(root, 'old-project');
  git(root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 'e2e@chord.invalid');
  git(repo, 'config', 'user.name', 'Chord e2e');
  writeFileSync(join(repo, 'README.md'), '# old project\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-q', '-m', 'readme');
  return { root, repo };
}

const PROMPT = 'Why does the login page reload twice?';
const REPLY = 'The form posts and the router navigates. Drop one of the two.';

/** The rows a version that ran Gemini left behind. */
function writeOldRows(profileDir, workItemId, lane) {
  const db = new DatabaseSync(join(profileDir, 'chord.db'));
  const then = Math.floor(Date.now() / 1000) - 7 * 24 * 3600;
  const ids = { chat: randomUUID(), terminal: randomUUID() };
  try {
    db.prepare('UPDATE work_items SET agent_provider = ? WHERE id = ?').run('gemini', workItemId);
    const session = db.prepare(
      `INSERT INTO agent_sessions
         (id, work_item_id, kind, agent_provider_id, communication, external_session_id, cwd, status, worktree_id, created_at, last_active_at)
       VALUES (?, ?, ?, 'gemini', 'pty', ?, ?, 'suspended', ?, ?, ?)`
    );
    for (const kind of ['chat', 'terminal'])
      session.run(ids[kind], workItemId, kind, randomUUID(), lane.path, lane.id, then, then);
    // As the bridge of an agent that ran in a terminal wrote them: replies are text, not turns.
    const message = db.prepare(
      `INSERT INTO chat_messages
         (id, work_item_id, session_id, sender_type, sender_name, content, message_type, metadata, synced_at, created_at, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, 'text', '{}', ?, ?, ?)`
    );
    const say = (sender, name, text, at) =>
      message.run(randomUUID(), workItemId, ids.chat, sender, name, text, at, at, at * 1000);
    say('human', 'You', PROMPT, then);
    say('agent', 'Gemini', REPLY, then + 5);
    db.prepare(
      `INSERT INTO app_settings (key, value) VALUES ('defaultAgent', '"gemini"')
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`
    ).run();
  } finally {
    db.close();
  }
}

async function createItem(account, name, repoId) {
  const { item } = await account.call('workItems.create', { name, repoId });
  let ready = item;
  await waitFor(
    async () => {
      const { items } = await account.call('workItems.getAll');
      ready = items.find((w) => w.id === item.id);
      if (ready?.provisionStatus !== 'ready') return false;
      const { worktrees } = await account.call('worktrees.list', item.id);
      return worktrees.every((w) => w.setupStatus !== 'pending' && w.setupStatus !== 'running');
    },
    120_000,
    `${name} to be checked out`
  );
  return ready;
}

/** An old session's row in the rail's Work item map, where a person finds it. */
const railRow = (page, saying) =>
  page
    .getByRole('button', { name: /Gemini[\s\S]*ended/i })
    .filter(saying)
    .first();

async function checkOldSessions(page, item) {
  await page.getByText(item.name, { exact: true }).first().click();
  await railRow(page, { hasText: '2 msgs' }).click();
  const notice = page.getByText(/^Gemini is no longer supported in Chord/);
  await notice.waitFor({ timeout: 30_000 });
  // Inside the chat: the rail shows the question too, as the work item's brief.
  const thread = page.getByTestId('chat-thread').filter({ visible: true });
  await thread.getByText(PROMPT).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot('old-chat') });
  verdict(
    'the old chat shows its history',
    (await thread.getByText(PROMPT).isVisible()) && (await thread.getByText(REPLY).isVisible()),
    await thread.innerText()
  );
  verdict(
    'it says Gemini is no longer supported and takes no message',
    (await notice.isVisible()) &&
      (await page
        .getByPlaceholder(/^Message the agent/)
        .filter({ visible: true })
        .count()) === 0,
    await notice.innerText()
  );

  await railRow(page, { hasNotText: 'msgs' }).click();
  const card = page.getByRole('heading', { name: 'Gemini is no longer supported' });
  await card.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot('old-terminal') });
  verdict(
    'the old terminal says so instead of failing to connect',
    (await card.isVisible()) && (await page.getByText('Terminal failed to connect').count()) === 0,
    await card.innerText()
  );
  const tabs = page.getByRole('tab', { name: /Gemini/ });
  verdict(
    'both old tabs still say Gemini',
    (await tabs.count()) >= 2,
    `${await tabs.count()} tabs`
  );
}

async function checkNothingOffersIt(page) {
  await page.getByRole('button', { name: 'New session', exact: true }).first().click();
  const menu = page.getByRole('menu').first();
  await menu.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot('plus-menu') });
  // An old chat is listed here too, as ended; what counts is what the menu starts.
  const starts = await menu.getByTitle(/^(Start a chat with|Open .* in a terminal)/).all();
  const offered = (await Promise.all(starts.map((entry) => entry.innerText()))).join(', ');
  verdict(
    'the + menu offers agents, Gemini not among them',
    /Claude Code/.test(offered) && !/Gemini/.test(offered),
    offered
  );
  await page.keyboard.press('Escape');
}

/** The create dialog names the agent new work gets, while the stored default is still Gemini. */
async function checkCreateDialog(page) {
  await page.getByRole('button', { name: /^New work item(?! in )/ }).click();
  const dialog = page.getByRole('dialog');
  const agent = dialog.getByRole('button', { name: /^Agent: / });
  await agent.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot('create-dialog') });
  const label = await agent.getAttribute('aria-label');
  verdict('the create dialog starts with Claude Code', label === 'Agent: Claude Code', label);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 15_000 });
}

async function checkSettings(page) {
  await page.getByTitle('Settings', { exact: true }).click();
  await page.getByRole('button', { name: 'Back to app' }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Agents & models', exact: true }).first().click();
  const note = page.getByText(/Your default was Gemini, which Chord no longer supports/);
  await note.waitFor({ timeout: 30_000 });
  await note.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot('settings-default-agent') });
  verdict(
    'Settings says what replaced the default',
    await note.isVisible(),
    await note.innerText()
  );
  await page.getByRole('button', { name: 'Keep Claude Code' }).click();
  await note.waitFor({ state: 'detached', timeout: 15_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot('settings-default-kept') });
  const text = await page.locator('body').innerText();
  verdict(
    'once kept, Settings names Gemini nowhere on the page',
    !/Gemini/.test(text) && /Claude Code/.test(text),
    'no mention left'
  );
  const search = page.getByLabel('Search settings');
  await search.fill('codex');
  const none = page.getByText(/^No settings match/);
  await page.waitForTimeout(500);
  const finds = (await none.count()) === 0;
  await search.fill('gemini');
  await none.waitFor({ timeout: 15_000 });
  await page.screenshot({ path: shot('settings-search') });
  verdict(
    'searching Settings finds Codex, and nothing for Gemini',
    finds && (await none.isVisible()),
    await none.innerText()
  );
  await search.fill('');
  await page.getByRole('button', { name: 'Back to app' }).click();
}

/** Back from Settings: the work item and its old sessions are where they were, nothing reopened. */
async function checkStillThere(page) {
  const tabs = page.getByRole('tab', { name: /Gemini/ });
  await page.getByRole('button', { name: 'New session', exact: true }).first().waitFor();
  await page.waitForTimeout(1_500);
  const kept = await tabs.count();
  await page.screenshot({ path: shot('back-from-settings') });
  verdict('both old tabs are still open after Settings', kept === 2, `${kept} tabs`);
}

async function main() {
  await assertServerHealthy();
  const scratch = createScratchRepo();
  const made = [];
  let account = await launchAccount({ seedProfile: SEED, label: 'retired-agent' });
  try {
    const { repo } = await account.call('repos.create', {
      path: scratch.repo,
      alias: 'old-project',
    });
    const item = await createItem(account, `Fix the login ${Date.now()}`, repo.id);
    made.push(item.id);
    const { worktrees } = await account.call('worktrees.list', item.id);
    const profileDir = account.instance.profileDir;
    await account.close({ keepProfile: true });
    writeOldRows(
      profileDir,
      item.id,
      worktrees.find((w) => w.isPrimary)
    );

    account = await launchAccount({
      seedProfile: SEED,
      label: 'retired-agent',
      reopenProfile: basename(profileDir),
    });
    const { page } = account.instance;
    try {
      await checkOldSessions(page, item);
      await checkNothingOffersIt(page);
      const next = await createItem(account, `After Gemini ${Date.now()}`, repo.id);
      made.push(next.id);
      verdict(
        'a new work item gets Claude Code while the stored default is still Gemini',
        next.agentProvider === 'claude',
        `agent ${next.agentProvider}`
      );
      await checkCreateDialog(page);
      await checkSettings(page);
      await checkStillThere(page);
    } catch (error) {
      // What the user was looking at when a check could not go on.
      await page.screenshot({ path: shot('failure') });
      throw error;
    }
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
