/**
 * A lane's setup has one set of names (devstation-eu3h.2): Settings › Run & test and the Run tab
 * call the same state the same thing. The bug this catches: a screen printing the stored value
 * ("Setup ok" beside the Run tab's "Done"), or any word of its own beside the shared name.
 *
 * The real screens render in Chromium; only the preload bridge is supplied, answering as main does
 * for a repository with one lane.
 */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { LaneSetupStatus } from '@shared/events/workItemEvents';
import type { LaneRunView } from '@shared/lane-runs';
import type { CheckoutOrigin } from '@shared/worktree-sources';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const REPO_ID = 'repo-1';
const LANE_ID = 'lane-1';
const LANE_NAME = 'Fix login';
const LANE_BRANCH = 'chord/fix-login';

interface SetupState {
  setupStatus: LaneSetupStatus | null;
  checkoutOrigin: CheckoutOrigin;
}

let lane: SetupState;

const unset = { value: null, layer: 'default' };

const ANSWERS: Record<string, () => unknown> = {
  'repoSettings.get': () => ({
    repo: { id: REPO_ID, path: '/repos/app', alias: 'app' },
    baseRef: 'origin/main',
    config: {
      ref: 'origin/main',
      oid: null,
      scripts: { setup: unset, test: unset, teardown: unset, run: { value: {}, layer: 'default' } },
      runMode: { value: 'perWorktree', layer: 'default' },
      agentStart: { value: 'waitForSetup', layer: 'default' },
    },
    configError: null,
    justMe: {},
    poolPath: '/lanes',
    teamFile: { path: '/repos/app/.chord.json', state: 'absent', writeBlocked: null },
  }),
  'repoSettings.getTrust': () => ({ alwaysTrusted: null, approvedLaneCount: 0 }),
  'repoSettings.listLanes': () => ({
    lanes: [
      {
        id: LANE_ID,
        workItemId: 'item-1',
        workItemName: LANE_NAME,
        branchName: LANE_BRANCH,
        path: '/lanes/fix-login',
        ...lane,
      },
    ],
  }),
  'laneRuns.get': (): LaneRunView => ({
    laneId: LANE_ID,
    repoId: REPO_ID,
    scripts: [],
    hasTest: false,
    runMode: 'perWorktree',
    configError: null,
    ports: { base: 50_000, size: 10 },
    runs: {
      laneId: LANE_ID,
      scripts: {},
      test: {
        status: 'idle',
        exitCode: null,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        ptySessionId: null,
      },
    },
    ...lane,
  }),
  'worktrees.getSetupLog': () => ({ log: '' }),
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      const answer = ANSWERS[channel];
      if (!answer) throw new Error(`the screen asked the main process for ${channel}`);
      return { success: true, data: answer() };
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

// The settings cards and the view registry import each other; the app enters that cycle at the registry.
await import('@renderer/app/view-registry');
const { WorkspaceNavigateContext } = await import('@renderer/lib/layout/navigation-provider');
const { RailScopeProvider } = await import('@renderer/features/right-rail/rail-context');
const { RunPanel } = await import('@renderer/features/right-rail/run/run-panel');
const { RepoRunSection } = await import('@renderer/features/settings/repo-page/repo-run-section');
const { useRepoSettings } = await import('@renderer/features/settings/repo-page/use-repo-settings');

afterEach(unmountAll);

function RunSettings() {
  const repo = useRepoSettings(REPO_ID);
  return repo.settings.data ? <RepoRunSection data={repo.settings.data} repo={repo} /> : null;
}

const RAIL_SCOPE = { workItemId: 'item-1', layoutKey: 'item-1', worktreeId: LANE_ID };

/** Every text on show in `area`, but for its buttons and the setup log. */
function readWords(area: Element): string[] {
  const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent?.trim() ?? '';
    if (text !== '' && !walker.currentNode.parentElement?.closest('button, pre')) words.push(text);
  }
  return words;
}

/** What Settings › Run & test says of the lane's setup: its row, less the lane's own names. */
async function readSettingsWords(): Promise<string[]> {
  const screen = mount(<RunSettings />, new QueryClient());
  const row = await vi.waitFor(() => {
    const found = [...screen.querySelectorAll('li')].find((li) =>
      li.textContent?.includes(LANE_NAME)
    );
    if (!found) throw new Error(`no row for the lane in: ${screen.textContent}`);
    return found;
  });
  return readWords(row).filter((text) => text !== LANE_NAME && text !== LANE_BRANCH);
}

/** What the Run tab's Setup section says, opened: a finished setup starts folded. */
async function readRunTabWords(): Promise<string[]> {
  const screen = mount(
    <WorkspaceNavigateContext.Provider value={() => {}}>
      <RailScopeProvider value={RAIL_SCOPE}>
        <RunPanel />
      </RailScopeProvider>
    </WorkspaceNavigateContext.Provider>,
    new QueryClient()
  );
  const header = await vi.waitFor(() => {
    const found = [...screen.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
      (button) => button.textContent?.trim() === 'Setup'
    );
    if (!found) throw new Error(`no Setup section in: ${screen.textContent}`);
    return found;
  });
  if (header.getAttribute('aria-expanded') === 'false') header.click();
  return vi.waitFor(() => {
    const words = readWords(header.closest('section')!);
    if (words.length === 0) throw new Error('the Setup section is still folded');
    return words;
  });
}

/** A new status must be named here too, or this does not compile. */
const NAME_BY_STATUS = {
  pending: 'Waiting to start',
  running: 'Running…',
  ok: 'Done',
  failed: 'Failed',
  skipped: "Skipped — you chose Don't run",
} satisfies Record<LaneSetupStatus, string>;

const CASES: (SetupState & { name: string })[] = [
  ...Object.entries(NAME_BY_STATUS).map(([status, name]) => ({
    setupStatus: status as LaneSetupStatus,
    checkoutOrigin: 'chord' as const,
    name,
  })),
  { setupStatus: null, checkoutOrigin: 'chord', name: 'Not tracked for this lane' },
  // Nobody was asked about an adopted checkout's setup, so neither screen may say they declined.
  { setupStatus: 'skipped', checkoutOrigin: 'adopted', name: 'Adopted — setup not run' },
  { setupStatus: 'ok', checkoutOrigin: 'adopted', name: 'Done' },
  { setupStatus: 'failed', checkoutOrigin: 'adopted', name: 'Failed' },
];

it.each(CASES)(
  'both screens call $setupStatus setup of a lane from $checkoutOrigin "$name"',
  async ({ name, ...state }) => {
    lane = state;

    expect({ settings: await readSettingsWords(), runTab: await readRunTabWords() }).toEqual({
      settings: [name],
      runTab: [name],
    });
  }
);

/**
 * The row is 344px wide in the smallest window (700px, `main/app/window.ts`). The longest name of a
 * state, on one line with the lane's own, left the lane 0px: the row no longer said which lane its
 * Run setup button acts on.
 */
it('keeps the lane’s name readable with the longest setup name in the smallest window', async () => {
  lane = { setupStatus: 'skipped', checkoutOrigin: 'chord' };
  const screen = mount(
    <div style={{ width: 344 }}>
      <RunSettings />
    </div>,
    new QueryClient()
  );
  const findText = (text: string) =>
    [...screen.querySelectorAll('li *')].find(
      (element) => element.children.length === 0 && element.textContent === text
    );
  await vi.waitFor(() => expect(findText(LANE_NAME)?.textContent).toBe(LANE_NAME));

  const row = screen.querySelector('li')!.getBoundingClientRect();
  for (const text of [LANE_NAME, NAME_BY_STATUS.skipped]) {
    const shown = findText(text)!;
    expect(shown.clientWidth).toBeGreaterThan(0);
    expect(shown.scrollWidth).toBeLessThanOrEqual(shown.clientWidth);
    expect(shown.getBoundingClientRect().right).toBeLessThanOrEqual(row.right);
  }
});
