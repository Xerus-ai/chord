/* global localStorage -- page.evaluate callbacks run inside the app window */
/**
 * Live check for the one list of setup steps (devstation-eu3h.5), driven
 * through the real UI on a throw-away profile:
 *
 *   1. Onboarding names five steps. Leaving it without a repository shows
 *      "Add a repository" on the dashboard, and every step the dashboard asks
 *      for has its onboarding name, with "Start your first work session" last.
 *   2. Add on that row attaches a repository, and the row goes.
 *   3. Onboarding, opened again, says the repository step is done.
 *   4. The other way round: a repository added in onboarding is not asked for
 *      on the dashboard.
 *   5. The command palette's Open Folder finishes the step too, with a
 *      repository that was archived: its folder can be added back.
 *   6. Where the workspace still has the name sign-in gave it, "Keep it" in
 *      Settings › Team takes that step off the dashboard. An account whose
 *      workspace was renamed has no such step: the run says so and goes on.
 *
 * The profile is a copy, so it is made a new user's: its repositories are
 * archived in the copy and its "has seen onboarding" mark is removed. Nothing
 * is renamed, no one is invited and no work item is made, so nothing reaches
 * the sync server.
 *
 * The OS folder picker is the one thing not driven: Playwright cannot click a
 * native dialog, so the main process's `dialog.showOpenDialog` answers with a
 * scratch repository.
 *
 *   CHORD_E2E_SOURCE=packaged CHORD_E2E_VIDEO=1 node scripts/e2e/suites/setup-checklist.mjs
 *
 * Screenshots: <e2e out>/screenshots/setup-checklist-NN-*.png.
 */
// e2e-proves: src/renderer/features/setup/**, src/renderer/features/onboarding/**, src/renderer/features/dashboard/**
// e2e-proves: src/renderer/features/settings/components/WorkspaceNameCard.tsx
// e2e-proves: src/renderer/features/command-palette/use-palette-commands.ts
// e2e-proves: src/renderer/lib/hooks/use-github-status.ts, src/renderer/lib/hooks/use-repos.ts
// e2e-proves: src/renderer/lib/hooks/use-work-items.ts, src/renderer/lib/providers/github-context-provider.tsx
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { e2eSource } from '../lib/e2e-source.mjs';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { createScratchRepo, removeScratchRepo } from '../lib/run-scratch.mjs';
import { launchSeededApp } from '../lib/seeded-app.mjs';

const SHOTS = E2E_SHOTS_DIR;
mkdirSync(SHOTS, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(SHOTS, `setup-checklist-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const REPO_STEP = 'Add a repository';
const NAME_STEP = 'Name your workspace';
const FIRST_SESSION = 'Start your first work session';

const checklist = (page) => page.getByRole('list', { name: 'Get set up' });
const stepRow = (page, title) => checklist(page).getByRole('listitem').filter({ hasText: title });
const dashboardSteps = (page) => checklist(page).locator('[data-step-title]').allInnerTexts();

/** The OS folder picker answers with `folder` (see the header). */
async function answerFolderPicker(app, folder) {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, folder);
}

async function archiveEveryRepo(rpc) {
  const listed = await rpc('repos.getAll');
  if (!listed.success) throw new Error(`repos.getAll: ${JSON.stringify(listed)}`);
  for (const repo of listed.data.repos) {
    await rpc('repos.setArchived', { id: repo.id, archived: true });
  }
}

async function openOnboarding({ page, session }) {
  await page.evaluate(
    (userId) => localStorage.removeItem(`chord:has-seen-onboarding:v2:${userId}`),
    session.user.userId
  );
  await page.reload();
  await page.getByRole('heading', { name: 'Set up Chord' }).waitFor({ timeout: 30_000 });
}

async function leaveOnboarding(page) {
  const exit = page.getByRole('button', { name: 'Open Chord' });
  await exit.click({ timeout: 90_000 }); // enabled once the agent scan ends
  await page.getByTitle('Settings', { exact: true }).waitFor({ timeout: 30_000 });
}

async function checkSkipped(instance) {
  const { page } = instance;
  await openOnboarding(instance);
  const titles = await page.getByRole('heading', { level: 2 }).allInnerTexts();
  await page.screenshot({ path: shot('onboarding-nothing-done') });
  await leaveOnboarding(page);

  await stepRow(page, REPO_STEP).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(3000); // the steps the sync server answers for come in
  await page.screenshot({ path: shot('dashboard-asks-for-the-repository') });
  const asked = await dashboardSteps(page);
  verdict(
    'a repository skipped in onboarding is asked for on the dashboard',
    asked.includes(REPO_STEP),
    asked.join(' / ')
  );
  // A member sees "You've joined a workspace" in onboarding and no naming step here.
  const renamed = asked.filter((step) => step !== FIRST_SESSION && !titles.includes(step));
  verdict(
    'every step on the dashboard has its onboarding name',
    renamed.length === 0,
    `onboarding: ${titles.join(' / ')}`
  );
  const last = asked.indexOf(FIRST_SESSION);
  verdict(
    'the first work session comes last, or is done in this profile',
    last === -1 || last === asked.length - 1,
    last === -1 ? 'the seed profile already has work items' : `row ${last + 1} of ${asked.length}`
  );
}

async function checkDoneOnDashboard(instance, repo) {
  const { app, page } = instance;
  await answerFolderPicker(app, repo);
  await stepRow(page, REPO_STEP).getByRole('button', { name: 'Add', exact: true }).click();
  await stepRow(page, REPO_STEP).waitFor({ state: 'detached', timeout: 15_000 });
  await page.screenshot({ path: shot('dashboard-repository-added') });
  verdict('adding a repository on the dashboard takes the step off', true, repo);

  await openOnboarding(instance);
  const section = page.getByRole('region', { name: REPO_STEP });
  await section.getByLabel('Done', { exact: true }).waitFor({ timeout: 15_000 });
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('onboarding-repository-done') });
  verdict('onboarding says that repository step is done', true, 'badge: Done');
}

async function checkDoneInOnboarding(instance, repo) {
  const { app, page, rpc } = instance;
  await archiveEveryRepo(rpc);
  await openOnboarding(instance);
  await answerFolderPicker(app, repo);
  const section = page.getByRole('region', { name: REPO_STEP });
  await section.getByRole('button', { name: 'Browse…' }).click();
  await section.getByLabel('Done', { exact: true }).waitFor({ timeout: 15_000 });
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('onboarding-repository-added') });
  await leaveOnboarding(page);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: shot('dashboard-does-not-ask-again') });
  const asked = await dashboardSteps(page);
  verdict(
    'a repository added in onboarding is not asked for on the dashboard',
    !asked.includes(REPO_STEP),
    asked.join(' / ') || 'no checklist'
  );
}

async function checkPalette({ app, page, rpc }, repo) {
  await archiveEveryRepo(rpc);
  await page.reload();
  await stepRow(page, REPO_STEP).waitFor({ timeout: 30_000 });
  await answerFolderPicker(app, repo);
  await page.keyboard.press('Control+K');
  await page.getByPlaceholder('Type a command or search...').fill('Open Folder');
  await page.keyboard.press('Enter');
  await page.getByText('Repository added').first().waitFor({ timeout: 15_000 });
  await page.getByTitle('Dashboard', { exact: true }).click();
  await stepRow(page, REPO_STEP).waitFor({ state: 'detached', timeout: 15_000 });
  await page.screenshot({ path: shot('dashboard-after-open-folder') });
  verdict('Open Folder brings an archived repository back and finishes the step', true, repo);
}

async function checkKeepName({ page }) {
  if (!(await dashboardSteps(page)).includes(NAME_STEP)) {
    console.log(`NOTE  this account's workspace already has a name of its own: no "${NAME_STEP}"`);
    return;
  }
  await stepRow(page, NAME_STEP).getByRole('button', { name: 'Name it' }).click();
  await page.getByRole('heading', { level: 2, name: 'Team' }).waitFor({ timeout: 15_000 });
  const keep = page.getByRole('button', { name: 'Keep it' });
  await keep.waitFor({ timeout: 15_000 });
  await page.screenshot({ path: shot('settings-keep-the-name') });
  await keep.click();
  await page.getByRole('button', { name: 'Back to app' }).click();
  await stepRow(page, NAME_STEP).waitFor({ state: 'detached', timeout: 15_000 });
  await page.screenshot({ path: shot('dashboard-name-kept') });
  verdict('keeping the workspace name in Settings takes the step off', true, 'Settings › Team');
}

async function main() {
  const repos = ['dashboard', 'onboarding'].map((from) =>
    createScratchRepo(`setup-${from}`, { 'README.md': `# added from ${from}\n` })
  );
  const instance = await launchSeededApp({
    source: e2eSource(),
    profilePrefix: 'chord-setup-checklist',
  });
  const { page, rpc } = instance;
  try {
    await page.getByTitle('Settings', { exact: true }).waitFor({ timeout: 60_000 });
    await archiveEveryRepo(rpc);
    await checkSkipped(instance);
    await checkDoneOnDashboard(instance, repos[0]);
    await checkDoneInOnboarding(instance, repos[1]);
    await checkPalette(instance, repos[0]);
    await checkKeepName(instance);
  } catch (error) {
    await page.screenshot({ path: shot('failure') });
    throw error;
  } finally {
    await instance.close();
    repos.forEach(removeScratchRepo);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
