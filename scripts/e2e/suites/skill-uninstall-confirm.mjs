/**
 * Skill safety, driven through the real built app (devstation-tv8n.76, .169):
 *   - creating a skill whose name a user's own ~/.claude/commands folder has
 *     is refused with the conflict shown in the dialog, and the folder stays;
 *   - Uninstall on a skill the user created asks first, naming its folder;
 *     Cancel deletes nothing; Delete skill deletes the folder and its link.
 *
 * The app runs on a throw-away HOME (USERPROFILE/HOME): ~/.agentskills and
 * the agent folders it writes are temp folders, never the user's own.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/skill-uninstall-confirm.mjs
 *
 * Screenshots: <e2e out>/screenshots/skill-uninstall-confirm-NN-*.png.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { launchSeededApp } from '../lib/seeded-app.mjs';

const SHOTS = E2E_SHOTS_DIR;
mkdirSync(SHOTS, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(SHOTS, `skill-uninstall-confirm-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const home = mkdtempSync(join(tmpdir(), 'chord-e2e-skills-home-'));
// Electron reads the app data folders under the user profile, so the temp
// HOME carries links to the real ones: the seeded profile is found where
// launchSeededApp copied it. They are unlinked before HOME is removed.
const appDataLinks = [
  [join(home, 'AppData', 'Roaming'), process.env.APPDATA],
  [join(home, 'AppData', 'Local'), process.env.LOCALAPPDATA],
];
mkdirSync(join(home, 'AppData'), { recursive: true });
for (const [link, target] of appDataLinks) {
  if (!target) throw new Error(`no real folder for ${link}`);
  symlinkSync(target, link, 'junction');
}

function removeHome() {
  for (const [link] of appDataLinks) {
    if (existsSync(link) && lstatSync(link).isSymbolicLink()) unlinkSync(link);
  }
  for (const [link] of appDataLinks) {
    if (existsSync(link)) throw new Error(`refusing to remove ${home}: ${link} is still there`);
  }
  rmSync(home, { recursive: true, force: true });
}
const userCommand = join(home, '.claude', 'commands', 'workflows', 'dev.md');
mkdirSync(join(home, '.claude', 'commands', 'workflows'), { recursive: true });
writeFileSync(userCommand, '# my own dev command\n');
const skillDir = join(home, '.agentskills', 'my-notes');
const agentLink = join(home, '.claude', 'commands', 'my-notes');

async function openSkills(page) {
  await page.getByTitle('Settings', { exact: true }).click();
  await page.getByRole('button', { name: 'Back to app' }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Skills', exact: true }).first().click();
  await page.getByRole('heading', { level: 2, name: 'Skills' }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'New Skill' }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(400);
}

const dialog = (page) => page.getByRole('dialog');

async function createSkill(page, name) {
  await page.getByRole('button', { name: 'New Skill' }).click();
  await dialog(page).getByLabel('Name').fill(name);
  await dialog(page).getByLabel('Description').fill('Notes I keep for my agents');
  await dialog(page)
    .getByRole('button', { name: /^Create/ })
    .click();
}

async function checkConflict(page) {
  await createSkill(page, 'workflows');
  const error = dialog(page).getByText(/Cannot add skill "workflows"/);
  await error.waitFor({ timeout: 15_000 });
  await page.screenshot({ path: shot('create-conflict-refused') });
  verdict(
    'creating "workflows" over the user’s ~/.claude/commands/workflows is refused',
    (await error.count()) === 1,
    (await error.textContent()) ?? ''
  );
  verdict(
    'the user’s command folder is untouched',
    readFileSync(userCommand, 'utf-8') === '# my own dev command\n' &&
      !lstatSync(join(home, '.claude', 'commands', 'workflows')).isSymbolicLink() &&
      !existsSync(join(home, '.agentskills', 'workflows')),
    userCommand
  );
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await dialog(page).waitFor({ state: 'detached', timeout: 15_000 });
}

async function openDetail(page) {
  await page.getByRole('button').filter({ hasText: 'my-notes' }).first().click();
  await dialog(page).getByRole('button', { name: 'Uninstall' }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(300);
}

async function checkUninstallConfirm(page) {
  await createSkill(page, 'my-notes');
  await dialog(page).waitFor({ state: 'detached', timeout: 15_000 });
  await page.getByRole('heading', { name: 'my-notes' }).first().waitFor({ timeout: 15_000 });
  verdict(
    'the app wrote to the temp HOME, not the real one',
    !existsSync(join(homedir(), '.agentskills', 'my-notes')) &&
      !existsSync(join(homedir(), '.claude', 'commands', 'my-notes')),
    `real home ${homedir()}`
  );
  verdict(
    'my-notes is created and linked into Claude Code',
    existsSync(join(skillDir, 'SKILL.md')) && lstatSync(agentLink).isSymbolicLink(),
    skillDir
  );
  await page.screenshot({ path: shot('skill-created') });

  await openDetail(page);
  await page.screenshot({ path: shot('detail-modal') });
  await dialog(page).getByRole('button', { name: 'Uninstall' }).click();
  const confirm = dialog(page).getByRole('button', { name: /^Delete skill/ });
  await confirm.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: shot('confirm-names-folder') });
  const text = (await dialog(page).textContent()) ?? '';
  verdict(
    'Uninstall asks first and the confirm names the folder it deletes',
    text.includes(skillDir) && /cannot be reinstalled/.test(text) && existsSync(skillDir),
    text
  );

  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await dialog(page).waitFor({ state: 'detached', timeout: 15_000 });
  await page.screenshot({ path: shot('cancelled') });
  verdict('Cancel deletes nothing', existsSync(join(skillDir, 'SKILL.md')), skillDir);

  await openDetail(page);
  await dialog(page).getByRole('button', { name: 'Uninstall' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Delete skill/ })
    .click();
  await page.getByText('Skill removed').first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: shot('deleted') });
  verdict(
    'Delete skill removes the folder and its agent link',
    !existsSync(skillDir) && !existsSync(agentLink),
    `${skillDir} exists: ${existsSync(skillDir)}, link exists: ${existsSync(agentLink)}`
  );
}

async function runChecks() {
  const instance = await launchSeededApp({
    source: 'built',
    profilePrefix: 'chord-skill-uninstall',
    env: { USERPROFILE: home, HOME: home },
  });
  const { page } = instance;
  try {
    await page.getByTitle('Settings', { exact: true }).waitFor({ timeout: 60_000 });
    await openSkills(page);
    await page.screenshot({ path: shot('skills-tab') });
    await checkConflict(page);
    await checkUninstallConfirm(page);
  } catch (error) {
    await page.screenshot({ path: shot('failure') });
    throw error;
  } finally {
    await instance.close();
  }
}

async function main() {
  try {
    await runChecks();
  } finally {
    removeHome();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`
${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
