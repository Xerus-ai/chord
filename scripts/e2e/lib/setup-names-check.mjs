/**
 * Reads what the two screens that name a lane's setup say of it, in the
 * packaged app (devstation-eu3h.2): the Run tab's Setup section and the lane's
 * row under Settings › Repository › Run & test › Run setup now. The suites
 * compare both with the one name the state has.
 */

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

/** Opens the repository's settings from the rail; returns its row for the lane of `workItemName`. */
export async function openSettingsLaneRow(page, { alias, workItemName }) {
  await page.getByText(alias, { exact: true }).first().hover();
  await page.getByRole('button', { name: `${alias} options` }).click();
  await page.getByRole('menuitem', { name: 'Repository settings' }).click();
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
