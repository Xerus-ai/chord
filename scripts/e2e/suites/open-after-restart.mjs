/**
 * A work item opened right after a restart, in the real built app (devstation-i3y5.39). Chord
 * readies its lanes one after another in the background once it has started; a person does not wait
 * for that. With many lanes in line before it, the last work item is opened at once:
 *
 *   1. The click comes while the lanes are still being readied (else the run proves nothing).
 *   2. From the click on, the right rail never shows a failed read, nor the raw code.
 *   3. Its commits show, and its files, without waiting for the lanes before it.
 *
 * Then a third work item, whose folder was moved away while the app was closed: it says so in
 * words, and once the folder is back Files fills by itself and shows a file made afterwards.
 *
 * The lanes in line are real checkouts of one scratch repository, their rows written into the run's
 * own throw-away profile while the app is closed: making each through the app takes seconds. They
 * belong to a first work item. The work items are deleted in the app at the end.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/open-after-restart.mjs
 *
 * Screenshots: <e2e out>/screenshots/open-after-restart-NN-*.png.
 */
// e2e-proves: src/main/core/worktrees/workspace-bridge.ts
// e2e-proves: src/main/core/git/controller.ts, src/main/core/fs/controller.ts
// e2e-proves: src/renderer/features/right-rail/lane-read-recovery.ts, src/renderer/main.tsx
// e2e-proves: src/renderer/features/right-rail/use-worktree-git.ts
// e2e-needs: neon
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { assertServerHealthy, launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';

const SEED = 'chord-p1-smoke';
/** Enough that readying them outlasts the app's own retries of a failed read (about 7 s). */
const LANES_IN_LINE = 90;
/** The commits read asks again every 15 s, so an error it met shows within this. */
const WATCH_MS = 20_000;
/** By then a failed commits read has used up its retries and shows. */
const COMMITS_WAIT_MS = 10_000;
const COMMIT = 'explain the project';

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `open-after-restart-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });

function createScratchRepo() {
  const root = mkdtempSync(join(tmpdir(), 'chord-open-after-restart-'));
  const repo = join(root, 'busy-project');
  git(root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 'e2e@chord.invalid');
  git(repo, 'config', 'user.name', 'Chord e2e');
  writeFileSync(join(repo, 'README.md'), '# busy project\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-q', '-m', COMMIT);
  return { root, repo };
}

async function createItem(account, name, repoId) {
  const { item } = await account.call('workItems.create', { name, repoId });
  await waitFor(
    async () => {
      const { items } = await account.call('workItems.getAll');
      if (items.find((w) => w.id === item.id)?.provisionStatus !== 'ready') return false;
      const { worktrees } = await account.call('worktrees.list', item.id);
      return worktrees.every((w) => w.setupStatus !== 'pending' && w.setupStatus !== 'running');
    },
    120_000,
    `${name} to be checked out`
  );
  return item;
}

/** Real lanes of `workItemId`, listed before the lane of `lastItemId`. */
function putLanesInLine(profileDir, scratch, workItemId, lastItemId) {
  const db = new DatabaseSync(join(profileDir, 'chord.db'));
  try {
    const insert = db.prepare(
      `INSERT INTO work_item_worktrees
         (id, work_item_id, path, branch_name, is_primary, created_at, target_ref, setup_status, title)
       VALUES (?, ?, ?, ?, 0, ?, 'main', 'ok', ?)`
    );
    const now = Math.floor(Date.now() / 1000);
    for (let n = 1; n <= LANES_IN_LINE; n += 1) {
      const branch = `in-line/${n}`;
      const checkout = join(scratch.root, 'lanes', String(n));
      git(scratch.repo, 'worktree', 'add', '-q', '-b', branch, checkout, 'main');
      insert.run(randomUUID(), workItemId, checkout, branch, now, `Lane ${n}`);
    }
    // The boot pass goes in table order.
    db.prepare(
      `UPDATE work_item_worktrees
          SET rowid = (SELECT max(rowid) + 1 FROM work_item_worktrees)
        WHERE work_item_id = ?`
    ).run(lastItemId);
  } finally {
    db.close();
  }
}

const readied = (account) => account.instance.readStdout().includes('boot acquisition complete');

async function openAndWatch(account, item) {
  const { page } = account.instance;
  const row = page.getByText(item.name, { exact: true }).first();
  await row.waitFor({ timeout: 30_000 });
  const stillReadying = !readied(account);
  await row.click();
  const clicked = Date.now();
  verdict(
    'the work item is opened while the lanes before it are still being readied',
    stillReadying,
    stillReadying ? `${LANES_IN_LINE} lanes in line` : 'they were all ready before the click'
  );

  const changesTab = page.getByRole('tab', { name: 'Changes' });
  await changesTab.click();
  // Folded until a person opens it.
  await page.getByRole('button', { name: /^Commits/i }).click();
  const commit = page.getByText(COMMIT).filter({ visible: true }).first();
  const failed = page.getByText(/^(Read|List|Resolve|Compare)[a-z ]* failed|not_found/);
  const seen = new Map();
  const file = page.getByText('README.md', { exact: true }).filter({ visible: true }).first();
  let commitsAfter = null;
  let filesOpened = false;
  let filesAfter = null;
  let readyAfter = null;
  while (Date.now() - clicked < WATCH_MS) {
    const after = Date.now() - clicked;
    for (const text of await failed.allInnerTexts()) {
      if (seen.has(text)) continue;
      seen.set(text, after);
      await page.screenshot({ path: shot('read-failed') });
    }
    if (commitsAfter === null && (await commit.isVisible())) {
      commitsAfter = after;
      await page.screenshot({ path: shot('commits') });
    }
    // Files is opened next, while the lanes are still in line; commits that never show do not hold it up.
    if (!filesOpened && (commitsAfter !== null || after > COMMITS_WAIT_MS)) {
      await page.getByRole('tab', { name: 'Files' }).click();
      filesOpened = true;
    }
    if (filesOpened && filesAfter === null && (await file.isVisible())) {
      filesAfter = after;
      await page.screenshot({ path: shot('files') });
      // Back, so the rest of the watch still sees a commits or changes read that fails late.
      await changesTab.click();
    }
    if (readyAfter === null && readied(account)) readyAfter = after;
    await page.waitForTimeout(100);
  }
  await page.screenshot({ path: shot('after-watching') });
  if (readyAfter === null) {
    await waitFor(() => readied(account), 120_000, 'every lane to be ready');
    readyAfter = Date.now() - clicked;
  }
  verdict(
    'no failed read shows from the click on',
    seen.size === 0,
    [...seen].map(([text, after]) => `"${text}" at ${after} ms`).join('; ') || 'none seen'
  );
  const shown = (ms) => (ms === null ? 'not shown' : `${ms} ms after the click`);
  for (const [what, after] of [
    ['commits', commitsAfter],
    ['files', filesAfter],
  ]) {
    verdict(
      `its ${what} show before the lanes in line are all ready`,
      after !== null && after < readyAfter,
      `${what} ${shown(after)}, all lanes ready ${readyAfter} ms after it`
    );
  }
}

/** `folder` is the item's checkout, moved to `<folder>-away` before this launch. */
async function openWithFolderAway(account, item, folder) {
  const { page } = account.instance;
  await page.getByText(item.name, { exact: true }).first().click();
  await page.getByRole('tab', { name: 'Files' }).click();
  const missing = page.getByText(/^List files failed: Its folder is missing/).first();
  await missing.waitFor({ timeout: 30_000 });
  await page.screenshot({ path: shot('folder-missing') });
  verdict('a lane whose folder is missing says so in words', true, await missing.innerText());

  renameSync(`${folder}-away`, folder);
  const back = Date.now();
  const listed = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first();
  const shows = (name) =>
    listed(name)
      .waitFor({ timeout: 40_000 })
      .then(
        () => true,
        () => false
      );
  const filled = await shows('README.md');
  await page.screenshot({ path: shot('folder-back') });
  verdict(
    'Files fills by itself once the folder is back',
    filled && (await missing.count()) === 0,
    filled ? `${Date.now() - back} ms after it` : 'still empty after 40 s'
  );
  writeFileSync(join(folder, 'made-later.md'), 'later\n');
  const refreshed = await shows('made-later.md');
  await page.screenshot({ path: shot('file-made-later') });
  verdict('Files shows a file made afterwards', refreshed, refreshed ? 'listed' : 'not listed');
}

async function main() {
  await assertServerHealthy();
  const scratch = createScratchRepo();
  const made = [];
  let account = await launchAccount({ seedProfile: SEED, label: 'open-after-restart' });
  try {
    const { repo } = await account.call('repos.create', {
      path: scratch.repo,
      alias: 'busy-project',
    });
    const busy = await createItem(account, `Many lanes ${Date.now()}`, repo.id);
    made.push(busy.id);
    const last = await createItem(account, `Opened first ${Date.now()}`, repo.id);
    made.push(last.id);
    const away = await createItem(account, `Folder away ${Date.now()}`, repo.id);
    made.push(away.id);
    const { worktrees } = await account.call('worktrees.list', away.id);
    const awayFolder = worktrees.find((w) => w.isPrimary).path;
    const { profileDir } = account.instance;
    await account.close({ keepProfile: true });
    putLanesInLine(profileDir, scratch, busy.id, last.id);
    renameSync(awayFolder, `${awayFolder}-away`);

    account = await launchAccount({
      seedProfile: SEED,
      label: 'open-after-restart',
      reopenProfile: basename(profileDir),
    });
    try {
      await openAndWatch(account, last);
      await openWithFolderAway(account, away, awayFolder);
    } catch (error) {
      // What the user was looking at when a check could not go on.
      await account.instance.page.screenshot({ path: shot('failure') });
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
