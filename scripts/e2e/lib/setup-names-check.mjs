/**
 * Reads what the two screens that name a lane's setup say of it, in the
 * packaged app (devstation-eu3h.2): the Run tab's Setup section and the lane's
 * row under Settings › Repository › Run & test › Run setup now. The suites
 * compare both with the one name the state has.
 */
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from './sharing/sharing-accounts.mjs';

const PRESENT_MS = 15_000;

/** The Run tab's Setup section of the work item on screen, unfolded. */
async function openRunTabSetup(page) {
  await page.getByRole('tab', { name: 'Run', exact: true }).click();
  const header = page.getByRole('button', { name: 'Setup', exact: true });
  await header.waitFor({ timeout: PRESENT_MS });
  // A finished setup starts folded.
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
  return page.locator('section').filter({ has: header });
}

/** Opens the repository's settings from the rail. */
export async function openRepositorySettings(page, alias) {
  await page.getByText(alias, { exact: true }).first().hover();
  await page.getByRole('button', { name: `${alias} options` }).click();
  await page.getByRole('menuitem', { name: 'Repository settings' }).click();
}

/** Opens the repository's settings; returns their row for the lane of `workItemName`. */
async function openSettingsLaneRow(page, { alias, workItemName }) {
  await openRepositorySettings(page, alias);
  const row = page
    .getByRole('region', { name: 'Run & test' })
    .getByRole('listitem')
    .filter({ hasText: workItemName });
  await row.waitFor({ timeout: 20_000 });
  await row.scrollIntoViewIfNeeded();
  return row;
}

/** Leaves settings for the view they were opened from. */
export async function closeSettings(page) {
  await page.getByRole('button', { name: 'Back to app' }).click();
  await page.getByRole('button', { name: 'Back to app' }).waitFor({ state: 'detached' });
}

/** Whether `area` comes to say exactly `name` somewhere, and what it says. */
async function readName(area, name) {
  const label = area.getByText(name, { exact: true });
  await label.waitFor({ timeout: PRESENT_MS }).catch(() => {});
  return {
    shown: await label.isVisible(),
    text: (await area.innerText()).replace(/\s+/g, ' ').trim(),
  };
}

/**
 * Checks that the Run tab, then Settings, call the lane's setup `name`. Starts
 * and ends on the work item. `shot(screen)` gives each screenshot's path.
 */
export async function checkSetupName(page, { alias, workItemName, name, shot, verdict }) {
  const runTab = await readName(await openRunTabSetup(page), name);
  await page.screenshot({ path: shot('run-tab') });
  const settings = await readName(await openSettingsLaneRow(page, { alias, workItemName }), name);
  await page.screenshot({ path: shot('settings') });
  await closeSettings(page);
  verdict(
    `the Run tab and Settings both call this setup "${name}"`,
    runTab.shown && settings.shown,
    `Run tab: "${runTab.text}"; Settings: "${settings.text}"`
  );
}

/**
 * Setup that runs until `setup-exit` appears beside it, then exits with the
 * code in it. It also ends once its folder is gone: Chord stops no running
 * setup, so a suite that failed meanwhile would leave it behind.
 */
const HELD_SETUP_SCRIPT = `const fs = require('node:fs');
const exitFile = require('node:path').join(__dirname, 'setup-exit');
console.log('setup waits');
setInterval(() => {
  if (!fs.existsSync(__dirname)) process.exit(1);
  if (!fs.existsSync(exitFile)) return;
  const code = Number(fs.readFileSync(exitFile, 'utf8'));
  fs.rmSync(exitFile);
  process.exit(code);
}, 200);
`;

/**
 * Takes a lane whose setup is done through Running…, Failed and Done, with a
 * just-me setup script (which asks nothing) started from Settings, and checks
 * the name both screens give each state. `marks` is a folder outside every
 * checkout. Starts and ends on the work item, without the script.
 */
export async function checkSetupNames(account, page, args) {
  const { alias, repoId, workItemName, laneId, marks, shot, verdict } = args;
  const readStatus = async () => (await account.call('laneRuns.get', laneId)).setupStatus;
  const waitForStatus = (status) =>
    waitFor(async () => (await readStatus()) === status, 30_000, `setup to be ${status}`);
  const checkName = (name, label) =>
    checkSetupName(page, {
      alias,
      workItemName,
      name,
      shot: (screen) => shot(`setup-${label}-${screen}`),
      verdict,
    });
  const saveSetupScript = (setup) =>
    account.call('repoSettings.updateJustMe', { repoId, patch: { scripts: { setup } } });
  // Written whole before it has its name, so the script never reads half of it.
  const endSetup = (code) => {
    writeFileSync(join(marks, 'setup-exit.tmp'), String(code));
    renameSync(join(marks, 'setup-exit.tmp'), join(marks, 'setup-exit'));
  };
  const runFromSettings = async () => {
    const row = await openSettingsLaneRow(page, { alias, workItemName });
    await row.getByRole('button', { name: 'Run setup' }).click();
    await waitForStatus('running');
    await closeSettings(page);
  };

  await checkName('Done', 'done');
  writeFileSync(join(marks, 'setup.cjs'), HELD_SETUP_SCRIPT);
  await saveSetupScript(`node "${join(marks, 'setup.cjs').replace(/\\/g, '/')}"`);
  try {
    await runFromSettings();
    await checkName('Running…', 'running');
    endSetup(1);
    await waitForStatus('failed');
    await checkName('Failed', 'failed');
    await runFromSettings();
    endSetup(0);
    await waitForStatus('ok');
    await checkName('Done', 'done-again');
  } finally {
    // A step failed while setup was held: the delete after this needs the checkout free.
    if ((await readStatus()) === 'running') {
      endSetup(0);
      await waitFor(async () => (await readStatus()) !== 'running', 30_000, 'setup to end');
    }
    await saveSetupScript(null);
  }
}
