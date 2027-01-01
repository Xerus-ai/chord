/**
 * Settings -> MCP after a change that only some agents took (devstation-tv8n.258), in the real
 * built app with the agents' own config files:
 *
 *   1. Cursor's config cannot be read. Saving a server for Claude Code and Codex says so, and the
 *      list shows what was saved all the same, without a reload.
 *   2. Removing that server fails for Cursor the same way, and the server leaves the list.
 *   3. Codex holds an HTTP server written by hand. Chord cannot add one there, but takes it off:
 *      Codex can be deselected and selected again, and the save removes it from Codex alone.
 *      Cursor has that server too, but its file could not be read when the list was loaded, so the
 *      list does not show it there. Readable again, it keeps its own entry (devstation-tv8n.257).
 *   4. Adding a custom server under the name of an added one is refused with the reason, the added
 *      one stays as it is, and another name is taken (devstation-8ou1).
 *
 * The app runs on a throw-away HOME (USERPROFILE/HOME), so every config it reads and writes is the
 * suite's own. Claude Code and Codex must be installed: only installed agents are offered.
 *
 *   CHORD_E2E_VIDEO=1 node scripts/e2e/suites/mcp-partial-failure.mjs
 *
 * Screenshots: <e2e out>/screenshots/mcp-partial-failure-NN-*.png. Those of the error name the
 * temporary folder; those of the list do not.
 */
// e2e-proves: src/renderer/features/mcp/**, src/main/core/mcp/**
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
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { e2eSource } from '../lib/e2e-source.mjs';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { launchSeededApp } from '../lib/seeded-app.mjs';

const BROKEN = '{ "mcpServers": { "mine": ';
const URL = 'https://mcp.example.com/mcp';

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const shot = (name) =>
  join(E2E_SHOTS_DIR, `mcp-partial-failure-${String(++shotCount).padStart(2, '0')}-${name}.png`);

const results = [];
function verdict(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const home = mkdtempSync(join(tmpdir(), 'chord-e2e-mcp-home-'));
// Electron finds the app data folders under the user profile, so the temp HOME links to the real
// ones, where launchSeededApp copied the profile. Unlinked before HOME is removed.
const appDataLinks = [
  [join(home, 'AppData', 'Roaming'), process.env.APPDATA],
  [join(home, 'AppData', 'Local'), process.env.LOCALAPPDATA],
];

const claudeConfig = join(home, '.claude.json');
const codexConfig = join(home, '.codex', 'config.toml');
const cursorConfig = join(home, '.cursor', 'mcp.json');

function makeHome() {
  mkdirSync(join(home, 'AppData'), { recursive: true });
  for (const [link, target] of appDataLinks) {
    if (!target) throw new Error(`no real folder for ${link}`);
    symlinkSync(target, link, 'junction');
  }
  mkdirSync(join(home, '.codex'));
  mkdirSync(join(home, '.cursor'));
  writeFileSync(
    claudeConfig,
    JSON.stringify({
      mcpServers: {
        docs: { command: 'old-docs-server' },
        remote: { type: 'http', url: URL },
      },
    })
  );
  writeFileSync(codexConfig, `[mcp_servers.remote]\nurl = "${URL}"\n`);
  writeFileSync(cursorConfig, BROKEN);
}

function removeHome() {
  for (const [link] of appDataLinks) {
    if (existsSync(link) && lstatSync(link).isSymbolicLink()) unlinkSync(link);
  }
  for (const [link] of appDataLinks) {
    if (existsSync(link)) throw new Error(`refusing to remove ${home}: ${link} is still there`);
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const claudeServers = () => JSON.parse(readFileSync(claudeConfig, 'utf8')).mcpServers;
const codexHolds = (name) => readFileSync(codexConfig, 'utf8').includes(`mcp_servers.${name}`);

/** An added server's card, by its title; an open dialog hides the list from assistive technology. */
const card = (page, name) =>
  page
    .getByRole('button', { includeHidden: true })
    .filter({ has: page.getByRole('heading', { name, exact: true, includeHidden: true }) })
    .first();
const dialog = (page) => page.getByRole('dialog');
// By its text: the logo's label is part of the button's name.
const agentButton = (page, name) => dialog(page).getByRole('button').filter({ hasText: name });

/** The agents whose logos the card shows. */
const agentsOn = async (page, name) => {
  const logos = await card(page, name)
    .locator('[role="img"], img')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? el.getAttribute('alt')));
  return logos.filter((label) => label === 'Claude Code' || label === 'Codex');
};

/** The heading and cards of the added servers. */
async function takeListPicture(page, name) {
  const added = page.getByRole('heading', { name: 'Added', exact: true }).locator('..');
  await added.screenshot({ path: shot(name) });
}

async function openMcp(page) {
  await page.getByTitle('Settings', { exact: true }).click();
  await page.getByRole('button', { name: 'Back to app' }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: /^MCP/ }).first().click();
  await card(page, 'docs').waitFor({ timeout: 30_000 });
}

/** Waits up to 10 s for the list to show it, without touching the page. */
async function listComes(page, holds) {
  for (let i = 0; i < 40; i += 1) {
    if (await holds()) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

async function checkSave(page) {
  await takeListPicture(page, 'list-before');
  await card(page, 'docs').click();
  await dialog(page).getByPlaceholder('npx').fill('new-docs-server');
  await agentButton(page, 'Codex').click();
  await dialog(page).getByRole('button', { name: /^Save/ }).click();
  const error = dialog(page).getByText(/Couldn.t save this server/);
  await error.waitFor({ timeout: 15_000 });
  const both = await listComes(
    page,
    async () => (await agentsOn(page, 'docs')).join() === 'Claude Code,Codex'
  );
  await page.screenshot({ path: shot('save-failed-for-cursor') });
  const text = await error.innerText();
  verdict('a save Cursor could not take says so', /cursor/i.test(text), text.slice(0, 90));
  verdict(
    'the other agents have it',
    claudeServers().docs.command === 'new-docs-server' && codexHolds('docs'),
    `Claude Code: ${claudeServers().docs.command}, Codex: ${codexHolds('docs')}`
  );
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached', timeout: 15_000 });
  await page.waitForTimeout(300);
  await takeListPicture(page, 'list-after-failed-save');
  verdict('the list shows it on both', both, (await agentsOn(page, 'docs')).join(', '));

  await card(page, 'docs').click();
  const command = await dialog(page).getByPlaceholder('npx').inputValue();
  verdict('opened again, it has the saved command', command === 'new-docs-server', command);
}

async function checkRemove(page) {
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await dialog(page)
    .getByText(/from all agents/)
    .waitFor({ timeout: 15_000 });
  await dialog(page)
    .getByRole('button', { name: /^Remove/ })
    .click();
  const toast = page.getByText('Failed to remove server').first();
  await toast.waitFor({ timeout: 15_000 });
  const gone = await listComes(page, async () => (await card(page, 'docs').count()) === 0);
  await page.screenshot({ path: shot('remove-failed-for-cursor') });
  await takeListPicture(page, 'list-after-failed-remove');
  verdict(
    'a remove Cursor could not take leaves the list as the other agents are',
    gone && !claudeServers().docs && !codexHolds('docs'),
    `in the list: ${!gone}, Claude Code: ${!!claudeServers().docs}, Codex: ${codexHolds('docs')}`
  );
  verdict(
    'Cursor’s own file is untouched',
    readFileSync(cursorConfig, 'utf8') === BROKEN,
    cursorConfig
  );
}

async function checkCodexOff(page) {
  const unseen = JSON.stringify({
    mcpServers: { remote: { url: URL, headers: { 'X-Own': 'mine' } } },
  });
  writeFileSync(cursorConfig, unseen);
  const listed = await card(page, 'remote')
    .locator('[aria-label="Cursor"], [alt="Cursor"]')
    .count();
  await card(page, 'remote').click();
  const codex = agentButton(page, 'Codex');
  const states = [await codex.getAttribute('aria-pressed')];
  for (let i = 0; i < 3 && (await codex.isEnabled()); i += 1) {
    await codex.click();
    states.push(await codex.getAttribute('aria-pressed'));
  }
  await dialog(page).screenshot({ path: shot('codex-deselected') });
  verdict(
    'Codex can be taken off an HTTP server it holds, and put back',
    states.join() === 'true,false,true,false',
    `selected: ${states.join(', ')}`
  );
  if (states.length < 4) return;
  await dialog(page).getByRole('button', { name: /^Save/ }).click();
  await dialog(page).waitFor({ state: 'detached', timeout: 15_000 });
  const only = await listComes(
    page,
    async () => (await agentsOn(page, 'remote')).join() === 'Claude Code'
  );
  await takeListPicture(page, 'list-codex-off');
  verdict(
    'the save takes it off Codex alone',
    only && !codexHolds('remote') && claudeServers().remote.url === URL,
    `list: ${(await agentsOn(page, 'remote')).join(', ')}, Codex: ${codexHolds('remote')}`
  );
  const kept = JSON.parse(readFileSync(cursorConfig, 'utf8')).mcpServers.remote;
  verdict(
    'Cursor keeps the server the list did not show there',
    listed === 0 && kept?.headers?.['X-Own'] === 'mine',
    `listed on Cursor before the save: ${listed > 0}, its entry: ${JSON.stringify(kept)}`
  );
}

async function checkNameTaken(page) {
  const before = JSON.stringify(claudeServers().remote);
  await page.getByRole('button', { name: 'Custom MCP' }).click();
  const name = dialog(page).getByPlaceholder('my-server');
  await name.waitFor({ timeout: 15_000 });
  await dialog(page).getByPlaceholder('npx').fill('notes-server');
  await agentButton(page, 'Claude Code').click();
  await name.fill('remote');
  const reason = dialog(page).getByRole('alert');
  await reason.waitFor({ timeout: 15_000 });
  const add = dialog(page).getByRole('button', { name: 'Add', exact: true });
  const refused = await add.isDisabled();
  const text = await reason.innerText();
  await dialog(page).screenshot({ path: shot('name-taken') });
  verdict('a name that is already added is refused, with the reason', refused, text);

  await name.fill('notes');
  await reason.waitFor({ state: 'detached', timeout: 15_000 });
  await dialog(page).screenshot({ path: shot('name-free') });
  await add.click();
  await dialog(page).waitFor({ state: 'detached', timeout: 15_000 });
  await card(page, 'notes').waitFor({ timeout: 15_000 });
  await takeListPicture(page, 'list-after-add');
  verdict(
    'another name is added, and the first server is as it was',
    claudeServers().notes?.command === 'notes-server' &&
      JSON.stringify(claudeServers().remote) === before,
    `notes: ${claudeServers().notes?.command}, remote: ${JSON.stringify(claudeServers().remote)}`
  );
}

async function main() {
  makeHome();
  try {
    const instance = await launchSeededApp({
      source: e2eSource(),
      profilePrefix: 'chord-mcp-partial-failure',
      env: { USERPROFILE: home, HOME: home },
    });
    const { page } = instance;
    try {
      await page.getByTitle('Settings', { exact: true }).waitFor({ timeout: 60_000 });
      await openMcp(page);
      await checkSave(page);
      await checkRemove(page);
      await checkCodexOff(page);
      await checkNameTaken(page);
    } catch (error) {
      // What the user was looking at when a check could not go on.
      await page.screenshot({ path: shot('failure') });
      throw error;
    } finally {
      await instance.close();
    }
  } finally {
    removeHome();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
