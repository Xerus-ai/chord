#!/usr/bin/env node
/**
 * Two real accounts: while the owner's agent has an open question, the
 * teammate's chat says it waits for the owner (devstation-eu3h.3).
 *
 *   1. The owner's agent asks; the owner sees the question card, and the
 *      sidebar, grouped by Status, says "Question to answer" on the item.
 *   2. The teammate sees "Waiting for the owner to answer a question", and
 *      nothing of the question: not in their window, not in the request row.
 *   3. The owner answers: the notice goes.
 *   4. The agent asks again, the owner skips: the notice comes and goes.
 *
 *   node scripts/e2e/lib/build-e2e-app.mjs   # the app in .e2e-app/
 *   pnpm run dev:server                  # the sync server
 *   CHORD_E2E_APP_DIR=.e2e-app node scripts/e2e/suites/shared-items-question.mjs
 *
 * Seed profiles as in shared-items-sharing.mjs. The owner's agent is real
 * (two short turns). Everything created is removed at the end; exits non-zero
 * on any failure, a cleanup failure included.
 */
// e2e-proves: src/shared/question-notice.ts, src/renderer/features/cloud-source/cloud-approval-cards.tsx
// e2e-proves: src/main/core/commands/permission-publication-service.ts, src/main/core/agent-sessions/respond-to-question.ts
// e2e-proves: src/renderer/features/app-sidebar/needs-you-label.ts
// e2e-needs: second-instance
import 'dotenv/config';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRunWorkItem } from '../lib/sharing/run-work-item.mjs';
import { assertServerHealthy, launchAccount, waitFor } from '../lib/sharing/sharing-accounts.mjs';
import { createCleanup, createResults, expectStatus } from '../lib/sharing/sharing-fixtures.mjs';
import { followLink, SHOT_DIR } from '../lib/sharing/teammate-ui-helpers.mjs';

const AUTHOR_PROFILE = process.env.CHORD_E2E_AUTHOR_PROFILE ?? 'chord-b';
const TEAMMATE_PROFILE = process.env.CHORD_E2E_TEAMMATE_PROFILE ?? 'chord-p1-smoke';
const NOTICE = 'Waiting for the owner to answer a question';
/** Words only the question holds: the teammate must never be sent them. */
const QUESTION = 'Which zebra colour should I use?';
const PRIVATE = /zebra|vermilion|cobalt/i;
const PROMPT =
  'This is an automated Chord test. Call the AskUserQuestion tool once, with exactly one ' +
  `question "${QUESTION}" and the two options "Vermilion" and "Cobalt". After I answer or ` +
  'skip, reply with one word: done.';

await assertServerHealthy();
const results = createResults();
const { check } = results;
const cleanup = createCleanup();
const stamp = Date.now();

async function shot(account, name) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await account.instance.page.screenshot({ path: join(SHOT_DIR, `shared-question-${name}.png`) });
}

const settles = (promise) =>
  promise.then(
    () => true,
    () => false
  );

const author = await launchAccount({ seedProfile: AUTHOR_PROFILE, label: 'author' });
const mate = await launchAccount({ seedProfile: TEAMMATE_PROFILE, label: 'teammate' });
let runError = null;
try {
  if (author.userId === mate.userId) {
    throw new Error(`${AUTHOR_PROFILE} and ${TEAMMATE_PROFILE} are signed in to the same account`);
  }
  const workItem = await createRunWorkItem({ author, stamp, cleanup });
  const itemPath = `/work-items/${workItem.id}`;
  expectStatus(
    await author.api('POST', `${itemPath}/members`, { email: mate.email, role: 'view' }),
    [200, 201],
    'inviting the teammate'
  );
  await followLink(author, `chord://open/work-item/${workItem.id}`);
  await followLink(mate, `chord://open/work-item/${workItem.id}`);
  const ownerPage = author.instance.page;
  const matePage = mate.instance.page;
  // The card, not the screen-reader region that says the same sentence.
  const notice = matePage
    .getByText(NOTICE, { exact: true })
    .and(matePage.locator(':not([role="status"])'))
    .filter({ visible: true });
  // Only the Status grouping words what an item waits for.
  await ownerPage.getByRole('tab', { name: 'Status', exact: true }).click();
  const ownerRow = ownerPage.locator('[data-sidebar-row]').filter({ hasText: workItem.name });
  const asksOwner = ownerRow.getByText('Question to answer', { exact: true });
  // A live region is only read out if it was there before its text arrived.
  const status = matePage.locator('[data-testid="question-status"]');
  check(
    'the live region waits, empty, before any question',
    (await settles(status.first().waitFor({ state: 'attached', timeout: 60_000 }))) &&
      (await status.allInnerTexts()).every((text) => text === '')
  );

  const pendingRows = async () =>
    expectStatus(
      await mate.api('GET', `${itemPath}/permission-requests?status=pending`),
      200,
      'the pending requests'
    );

  for (const [round, action] of [
    ['answer', 'Answer'],
    ['skip', 'Skip'],
  ]) {
    await author.call('chatMessages.sendToAgent', { workItemId: workItem.id, content: PROMPT });
    const skip = ownerPage.getByRole('button', { name: 'Skip', exact: true });
    await skip.waitFor({ timeout: 180_000 });
    const worded = await settles(asksOwner.first().waitFor({ timeout: 45_000 }));
    await shot(author, `${round}-1-owner-asked`);
    check(`${round}: the owner's sidebar says there is a question to answer`, worded);

    const shown = await settles(notice.first().waitFor({ timeout: 45_000 }));
    await shot(mate, `${round}-2-teammate-notice`);
    check(`${round}: the teammate sees the notice while the question is open`, shown);
    check(
      `${round}: the live region says it to a screen reader`,
      (await status.filter({ hasText: NOTICE }).count()) > 0
    );

    const rows = await pendingRows();
    check(
      `${round}: the published row holds nothing of the question`,
      rows.length === 1 && !PRIVATE.test(JSON.stringify(rows)),
      JSON.stringify(rows)
    );
    const dock = matePage.locator('[data-testid="chat-dock"]').filter({ visible: true }).first();
    const dockText = shown ? await dock.innerText() : '';
    check(
      `${round}: the teammate's notice shows nothing of the question`,
      dockText.includes(NOTICE) && !PRIVATE.test(dockText),
      JSON.stringify(dockText)
    );

    if (action === 'Answer') {
      await ownerPage.getByRole('radio', { name: /Vermilion/ }).click();
    }
    await ownerPage.getByRole('button', { name: action, exact: true }).click();

    const gone = await settles(
      waitFor(async () => (await notice.count()) === 0, 45_000, 'the notice to go')
    );
    await shot(mate, `${round}-3-teammate-cleared`);
    check(`${round}: the notice goes once the owner chose ${action}`, gone);
    const emptied = await settles(
      waitFor(
        async () => (await status.allInnerTexts()).every((text) => text === ''),
        45_000,
        'the live region to empty'
      )
    );
    check(`${round}: the live region empties once the owner chose ${action}`, emptied);
    const unworded = await settles(
      waitFor(async () => (await asksOwner.count()) === 0, 45_000, 'the sidebar label to go')
    );
    check(`${round}: the sidebar's label goes once the owner chose ${action}`, unworded);
    check(`${round}: no request is left pending`, (await pendingRows()).length === 0);
    await waitFor(
      async () => {
        const { turns } = await author.call('chatMessages.getTimelineTurns', {
          workItemId: workItem.id,
        });
        return turns.every((turn) => turn.status === 'complete');
      },
      180_000,
      'the owner’s turn to finish'
    );
  }
} catch (error) {
  runError = error;
  console.error(error);
  await shot(author, 'failure-owner').catch(() => {});
  await shot(mate, 'failure-teammate').catch(() => {});
}

const cleanupFailures = await cleanup.run();
await author.close();
await mate.close();
const failed = results.failures() + cleanupFailures + (runError ? 1 : 0);
console.log(failed ? `${failed} failure(s)` : 'all checks passed');
process.exit(failed ? 1 : 0);
