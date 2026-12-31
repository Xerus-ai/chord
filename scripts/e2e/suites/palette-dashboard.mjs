// e2e-proves: src/renderer/features/command-palette/**, src/renderer/features/dashboard/**
/* global document -- page.evaluate callbacks run inside the app window */
/**
 * The command palette and the dashboard over the seed profile's own work items
 * (devstation-4x42.283):
 *   - the dashboard shows the seed's work items in its sections, and a card
 *     opens its item;
 *   - Search opens the palette, its Work Items list is what the app holds, a
 *     typed name narrows it to that item, and Enter opens the item;
 *   - a query nothing matches says so.
 *
 *   CHORD_E2E_APP_DIR=.e2e-app node scripts/e2e/suites/palette-dashboard.mjs
 *
 * Needs at least two work items in the seed profile; it changes none. The
 * dashboard's completed rows show only for a merged item, which the seed may
 * not have. Screenshots: <e2e out>/screenshots/palette-dashboard-NN-*.png.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { E2E_SHOTS_DIR } from '../lib/experience/run-record.mjs';
import { launchSeededApp } from '../lib/seeded-app.mjs';

mkdirSync(E2E_SHOTS_DIR, { recursive: true });
let shotCount = 0;
const results = [];
function verdict(name, ok, detail) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const instance = await launchSeededApp({
  source: 'built',
  profilePrefix: 'chord-e2e-palette-dashboard',
});
const { page, rpc } = instance;
async function shot(name) {
  await page.waitForTimeout(400); // the open and close transitions take 120 ms
  const file = `palette-dashboard-${String(++shotCount).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: join(E2E_SHOTS_DIR, file) });
}
const openItemId = () =>
  page.evaluate(
    () => document.querySelector('[data-sidebar-row][data-active="true"]')?.textContent ?? ''
  );

try {
  await page.waitForSelector('[data-sidebar-row]', { timeout: 60_000 });
  const listed = await rpc('workItems.getAll');
  if (!listed.success) throw new Error(`workItems.getAll failed: ${JSON.stringify(listed.error)}`);
  const names = listed.data.items.map((item) => item.name);
  if (names.length < 2)
    throw new Error(`the seed profile has ${names.length} work item(s), needs 2`);

  await page.getByRole('button', { name: 'Dashboard' }).click();
  const sections = page
    .locator('main section, section')
    .filter({ has: page.locator('.section-header') });
  await sections.first().waitFor({ timeout: 30_000 });
  await shot('dashboard');
  const text = await sections.allInnerTexts();
  const shown = names.filter((name) => text.some((section) => section.includes(name)));
  verdict(
    'the dashboard shows the work items',
    shown.length > 0,
    `${shown.length} of ${names.length}`
  );
  await sections.getByText(shown[0], { exact: true }).first().click();
  await page
    .getByRole('button', { name: /^(Show|Hide) right panel$/ })
    .waitFor({ timeout: 30_000 });
  await shot('card-opened');
  verdict('a card opens its item', (await openItemId()).includes(shown[0]), shown[0]);

  const palette = page.getByRole('dialog', { name: 'Command Palette' });
  const search = page.getByRole('button', { name: /^Search/ });
  await search.click();
  await palette.getByRole('button', { name: 'Work Items' }).click();
  const options = palette.getByRole('option');
  await options.first().waitFor({ timeout: 15_000 });
  await shot('palette-work-items');
  const count = await options.count();
  verdict(
    'the palette lists the work items',
    count === Math.min(names.length, 8),
    `${count} rows for ${names.length} items`
  );

  const target = names.slice(0, 8).find((name) => name !== shown[0]);
  await palette.getByPlaceholder('Type a command or search...').fill(target);
  await shot('palette-typed');
  const first = await options.first().innerText();
  verdict('a typed name comes first', first.includes(target), first.replace(/\n/g, ' '));
  await page.keyboard.press('Enter');
  await palette.waitFor({ state: 'hidden', timeout: 10_000 });
  await shot('palette-opened-item');
  verdict('Enter opens that item', (await openItemId()).includes(target), target);

  await search.click();
  await palette.getByPlaceholder('Type a command or search...').fill('zzqqxx no such thing');
  await palette.getByText('No results found.').waitFor({ timeout: 10_000 });
  await shot('palette-no-results');
  verdict('a query nothing matches says so', (await options.count()) === 0, 'No results found.');
} catch (error) {
  await shot('failure');
  console.error(`FAIL  ${error instanceof Error ? error.stack : String(error)}`);
  results.push(false);
} finally {
  await instance.close();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
if (results.includes(false)) process.exitCode = 1;
