import { randomUUID } from 'node:crypto';
import { waitFor } from './sharing-accounts.mjs';
import { createCloudWorkItem, expectStatus } from './sharing-fixtures.mjs';
import { followLink } from './teammate-ui-helpers.mjs';

const settles = (promise) =>
  promise.then(
    () => true,
    () => false
  );

/** One finished agent turn, pushed the way the owner's app pushes it (PUT /messages/bulk). */
async function pushTurn(author, workItemId, { sessionId, agentName, text }) {
  const now = Date.now();
  expectStatus(
    await author.api('PUT', `/work-items/${workItemId}/messages/bulk`, {
      messages: [
        {
          id: randomUUID(),
          session_id: sessionId,
          sender_type: 'agent',
          sender_name: agentName,
          content: '',
          message_type: 'agent_turn',
          metadata: {
            turnId: randomUUID(),
            items: [{ kind: 'text', id: randomUUID(), text }],
            startedAt: now,
          },
          created_at: new Date(now).toISOString(),
        },
      ],
    }),
    200,
    `push ${agentName}'s turn`
  );
}

/**
 * Checks 9i-9k (devstation-eu3h.6): with one agent the item chat shows no
 * agent name; once a second agent's turn arrives, each change of speaker is
 * named, for a screen reader too (the accessibility tree, in reading order).
 */
async function runAgentNameChecks({ author, mate, workItemId, check, shot }) {
  const { page } = mate.instance;
  const transcript = page.locator('[data-testid="chat-transcript"]:visible').first();
  const names = async () =>
    (await transcript.innerText())
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line === 'Claude Code' || line === 'Codex');
  const push = async (turn) => {
    await pushTurn(author, workItemId, turn);
    return settles(transcript.getByText(turn.text).first().waitFor({ timeout: 30_000 }));
  };
  const claude = { sessionId: randomUUID(), agentName: 'Claude Code' };
  const codex = { sessionId: randomUUID(), agentName: 'Codex' };

  const oneAgent =
    (await push({ ...claude, text: 'I wrote the parser.' })) &&
    (await push({ ...claude, text: 'I added its tests.' }));
  const namesWithOne = await names();
  await shot(mate, 'teammate-item-chat-one-agent');
  check(
    '9i  one agent in the item chat: its turns show, and no agent name',
    oneAgent && namesWithOne.length === 0,
    `turns ${oneAgent}, names ${JSON.stringify(namesWithOne)}`
  );

  const twoAgents =
    (await push({ ...codex, text: 'I reviewed the parser.' })) &&
    (await push({ ...claude, text: 'I fixed what Codex found.' }));
  const namesWithTwo = await names();
  await shot(mate, 'teammate-item-chat-two-agents');
  check(
    '9j  a second agent joins: the name shows at each change of speaker, and only there',
    twoAgents && namesWithTwo.join(' > ') === 'Claude Code > Codex > Claude Code',
    `turns ${twoAgents}, names ${namesWithTwo.join(' > ')}`
  );

  const tree = await transcript.ariaSnapshot();
  const spoken = [
    'Claude Code',
    'I wrote the parser.',
    'Codex',
    'I reviewed the parser.',
    'Claude Code',
    'I fixed what Codex found.',
  ];
  let from = 0;
  const missing = spoken.find((words) => {
    const at = tree.indexOf(words, from);
    from = at + words.length;
    return at === -1;
  });
  check(
    '9k  …and a screen reader meets each name before the words it belongs to',
    missing === undefined,
    missing === undefined ? '' : `not in order: ${missing}\n${tree}`
  );
}

/**
 * Checks 9d-9e (step 4 decisions 5 and 7): a work item whose owner has
 * published no chat. The teammate's whole chat is the Work item chat tab,
 * focused, with the item's thread; being in it counts as presence, so their
 * row on the item names the chat. Then 9i-9k, the names of its agents.
 */
export async function runTeammateItemChatChecks({
  author,
  mate,
  orgId,
  stamp,
  cleanup,
  results,
  shot,
}) {
  const { check } = results;
  const { page } = mate.instance;
  const workItemId = await createCloudWorkItem(author, {
    orgId,
    name: `Step 4 e2e ${stamp} — no chats`,
    generalAccess: 'invited',
    generalRole: 'view',
  });
  cleanup.add('delete the no-chats work item', () =>
    author.api('DELETE', `/work-items/${workItemId}`)
  );
  const itemPath = `/work-items/${workItemId}`;
  expectStatus(
    await author.api('POST', `${itemPath}/members`, { email: mate.email, role: 'view' }),
    [200, 201],
    'share the no-chats item'
  );

  await followLink(mate, `chord://open/work-item/${workItemId}`);
  const tab = page.locator('[role="tab"][title="The work item\'s chat"]').first();
  const shown = await settles(tab.waitFor({ timeout: 45_000 }));
  const selected = shown && (await tab.getAttribute('aria-selected')) === 'true';
  const threads = await page.locator('[data-testid="chat-thread"]').count();
  await shot(mate, 'teammate-item-chat');
  check(
    '9d  no chat published: the teammate is in the Work item chat tab, focused',
    shown && selected && threads > 0,
    `tab ${shown}, selected ${selected}, ${threads} chat threads`
  );

  let row = null;
  const present = await settles(
    waitFor(
      async () => {
        const rows = (await author.api('GET', `/presence/${workItemId}`)).body ?? [];
        row = rows.find((r) => r.email === mate.email) ?? null;
        return row?.cursor_position?.file === 'session:work-item-chat';
      },
      30_000,
      'the teammate’s presence in the item chat'
    )
  );
  check(
    '9e  …and being in it counts: their presence names the chat',
    present,
    JSON.stringify(row && { cursor_position: row.cursor_position, active_view: row.active_view })
  );

  await runAgentNameChecks({ author, mate, workItemId, check, shot });
}
