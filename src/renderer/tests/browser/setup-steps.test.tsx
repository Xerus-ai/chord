/**
 * One list of setup steps for onboarding and the dashboard (devstation-eu3h.5). The bugs these
 * catch: a step skipped in onboarding that nothing asks for again, a step finished on one screen
 * and still asked for on the other, and one step under two names.
 *
 * The real screens render in Chromium. The preload bridge answers as main does for one machine,
 * whose repositories, GitHub link and agents a test can change; the sync server's answers come
 * from the local stand-in.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

// The local stand-in (cloud-api-stand-in.setup.ts); vitest.config.ts points the renderer at it.
const CLOUD = import.meta.env.VITE_CLOUD_API_URL;
const ORG = 'org-setup-steps';

const machine = {
  repos: [] as { id: string; path: string; alias: string }[],
  workItems: [] as { id: string; name: string }[],
  githubConnected: false,
  githubReachable: true,
  claudeInstalled: true,
  codexInstalled: false,
  defaultAgent: 'claude',
};

const connection = { connected: false, capabilities: {} };

const ANSWERS: Record<string, (arg?: unknown, second?: unknown) => unknown> = {
  'app.setWindowChromeTheme': () => undefined,
  'account.getSession': () => ({
    isSignedIn: true,
    hasAccount: true,
    authState: 'signed_in',
    user: { userId: 'user-1', username: 'Dana', email: 'dana@acme.dev', orgId: ORG },
  }),
  'account.getAccessToken': () => 'token',
  'account.checkHealth': () => true,
  // The app's own theme setting is read too, by the ThemeProvider around the screen.
  'appSettings.getWithMeta': (key) => ({
    value: key === 'defaultAgent' ? machine.defaultAgent : null,
    defaults: 'claude',
    overrides: {},
  }),
  'appSettings.update': (_key, value) => {
    machine.defaultAgent = value as string;
  },
  'dependencies.probeAll': () => undefined,
  'dependencies.probeCategory': () => undefined,
  'dependencies.getAll': () => ({
    claude: {
      id: 'claude',
      category: 'agent',
      status: machine.claudeInstalled ? 'available' : 'missing',
    },
    codex: {
      id: 'codex',
      category: 'agent',
      status: machine.codexInstalled ? 'available' : 'missing',
    },
  }),
  'skills.getDetectedAgents': () => ({ success: true, data: [] }),
  'issues.checkAllConnections': () => ({
    linear: connection,
    github: connection,
    jira: connection,
  }),
  'github.getStatus': () => {
    if (!machine.githubReachable) throw new Error('getaddrinfo ENOTFOUND api.github.com');
    return { authenticated: machine.githubConnected, user: null, tokenSource: null };
  },
  'github.connectOAuth': () => {
    machine.githubConnected = true;
    return { success: true };
  },
  'repos.getAll': () => ({ success: true, data: { repos: [...machine.repos] } }),
  'repos.create': (args) => {
    const { path, alias } = args as { path: string; alias: string };
    const repo = { id: path, path, alias };
    machine.repos.push(repo);
    return { success: true, data: { repo } };
  },
  'app.openSelectDirectoryDialog': () => '/work/app',
  'workItems.getAll': () => ({ success: true, data: { items: [...machine.workItems] } }),
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, arg?: unknown, second?: unknown) => {
      const answer = ANSWERS[channel];
      if (!answer) throw new Error(`the screen asked the main process for ${channel}`);
      return answer(arg, second);
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

// The app enters the views' import cycle at the registry.
await import('@renderer/app/view-registry');
const { queryClient } = await import('@renderer/lib/query-client');
const { dependenciesStore } = await import('@renderer/lib/stores/app-state');
const { WorkspaceNavigateContext } = await import('@renderer/lib/layout/navigation-provider');
const { ModalProvider } = await import('@renderer/lib/modal/modal-provider');
const { GithubContextProvider } = await import('@renderer/lib/providers/github-context-provider');
const { ThemeProvider } = await import('@renderer/lib/providers/theme-provider');
const { OnboardingView } = await import('@renderer/features/onboarding/onboarding-view');
const { DashboardSetup } = await import('@renderer/features/dashboard/dashboard-setup');
const { InviteSection } = await import('@renderer/features/dashboard/invite-section');
const { WorkspaceNameCard } = await import(
  '@renderer/features/settings/components/WorkspaceNameCard'
);
const { useKeptWorkspaceNames } = await import('@renderer/features/setup/workspace-name-choice');

const ONBOARDING_TITLES = [
  'Name your workspace',
  'Set up your default agent',
  'Connect GitHub',
  'Add a repository',
  'Invite your team',
];
const FIRST_SESSION = 'Start your first work session';

async function cloudAnswers(answers: Record<string, unknown>): Promise<void> {
  await fetch(`${CLOUD}/__answers`, { method: 'PUT', body: JSON.stringify(answers) });
}

const workspace = (name: string) => ({
  'GET /organizations': [{ org_id: ORG, role: 'owner', name, slug: null, created_at: '' }],
});
const people = (members: number, invites: string[]) => ({
  [`GET /organizations/${ORG}/members`]: Array.from({ length: members }, (_, i) => ({
    user_id: `user-${i + 1}`,
  })),
  [`GET /organizations/${ORG}/invites`]: invites.map((status, i) => ({ id: `i-${i}`, status })),
});

/** What the dashboard's list asks for, top to bottom. */
const dashboardSteps = () =>
  page
    .getByRole('list', { name: 'Get set up' })
    .getByRole('listitem')
    .elements()
    .map((item) => item.querySelector('[data-step-title]')?.textContent);

/** The onboarding section of a step says it is done. */
const doneInOnboarding = (title: string) =>
  page.getByRole('region', { name: title }).getByLabelText('Done', { exact: true }).elements()
    .length === 1;

const navigations: unknown[][] = [];

function openDashboard({ withInviteForm = false } = {}): HTMLElement {
  return mount(
    <ModalProvider>
      <GithubContextProvider>
        <WorkspaceNavigateContext.Provider value={(...args: unknown[]) => navigations.push(args)}>
          <DashboardSetup onStartSession={() => navigations.push(['composer'])} />
          {withInviteForm && <InviteSection orgId={ORG} />}
        </WorkspaceNavigateContext.Provider>
      </GithubContextProvider>
    </ModalProvider>,
    queryClient
  );
}

function openOnboarding(): void {
  mount(
    <ThemeProvider>
      <OnboardingView onComplete={unmountAll} />
    </ThemeProvider>,
    queryClient
  );
}

async function leaveOnboarding(): Promise<void> {
  const exit = page.getByRole('button', { name: 'Open Chord' });
  await expect.element(exit).toBeEnabled();
  await exit.click();
}

beforeEach(async () => {
  Object.assign(machine, {
    repos: [],
    workItems: [],
    githubConnected: false,
    githubReachable: true,
    claudeInstalled: true,
    codexInstalled: false,
    defaultAgent: 'claude',
  });
  navigations.length = 0;
  useKeptWorkspaceNames.setState({ kept: {} });
  await cloudAnswers({ ...workspace("Dana's workspace"), ...people(1, []) });
  await dependenciesStore.refreshAgents();
});

afterEach(() => {
  unmountAll();
  queryClient.clear();
});

describe('setup steps on onboarding and the dashboard', () => {
  it('asks on the dashboard for everything onboarding skipped, by the same names', async () => {
    openOnboarding();
    for (const title of ONBOARDING_TITLES) {
      await expect.element(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    }
    await expect.poll(() => doneInOnboarding('Set up your default agent')).toBe(true);
    await leaveOnboarding();

    openDashboard();
    await expect
      .poll(dashboardSteps)
      .toEqual([
        ...ONBOARDING_TITLES.filter((title) => title !== 'Set up your default agent'),
        FIRST_SESSION,
      ]);
  });

  it('does not ask on the dashboard for what onboarding finished', async () => {
    openOnboarding();
    await page.getByRole('button', { name: 'Keep it' }).click();
    await page
      .getByRole('region', { name: 'Connect GitHub' })
      .getByRole('button', { name: 'Connect' })
      .first()
      .click();
    await page.getByRole('button', { name: 'Browse…' }).click();
    for (const title of ['Name your workspace', 'Connect GitHub', 'Add a repository']) {
      await expect.poll(() => doneInOnboarding(title), { message: title }).toBe(true);
    }
    await leaveOnboarding();

    openDashboard();
    await expect.poll(dashboardSteps).toEqual(['Invite your team', FIRST_SESSION]);
  });

  it('counts a repository added on the dashboard as done in onboarding', async () => {
    openDashboard();
    await expect.poll(dashboardSteps).toContain('Add a repository');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect.poll(dashboardSteps).not.toContain('Add a repository');
    unmountAll();

    openOnboarding();
    await expect.poll(() => doneInOnboarding('Add a repository')).toBe(true);
  });

  it('counts a workspace name kept in Settings as done on both', async () => {
    openDashboard();
    await expect.poll(dashboardSteps).toContain('Name your workspace');
    mount(<WorkspaceNameCard orgId={ORG} />, queryClient);
    await page.getByRole('button', { name: 'Keep it' }).click();
    await expect.poll(dashboardSteps).not.toContain('Name your workspace');
    expect(page.getByRole('button', { name: 'Keep it' }).elements()).toHaveLength(0);
    unmountAll();

    openOnboarding();
    await expect.poll(() => doneInOnboarding('Name your workspace')).toBe(true);
  });

  it('counts a workspace renamed in onboarding as done on the dashboard', async () => {
    openOnboarding();
    const field = page.getByRole('textbox', { name: 'Workspace name' });
    await field.fill('Acme Engineering');
    await cloudAnswers(workspace('Acme Engineering'));
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => doneInOnboarding('Name your workspace')).toBe(true);
    await leaveOnboarding();

    openDashboard();
    await expect
      .poll(dashboardSteps)
      .toEqual(['Connect GitHub', 'Add a repository', 'Invite your team', FIRST_SESSION]);
  });

  it('keeps the default agent chosen in Settings when onboarding runs again', async () => {
    machine.codexInstalled = true;
    machine.defaultAgent = 'codex';
    await dependenciesStore.refreshAgents();
    openOnboarding();
    await expect.element(page.getByRole('radio', { name: /Codex/ })).toBeChecked();
    await leaveOnboarding();
    expect(machine.defaultAgent).toBe('codex');
  });

  it('leaves the agent step open in onboarding when none is installed, without trapping', async () => {
    machine.claudeInstalled = false;
    openOnboarding();
    await expect.element(page.getByRole('button', { name: 'Open Chord' })).toBeEnabled();
    await expect.element(page.getByText('No coding agents found on this machine.')).toBeVisible();
    expect(doneInOnboarding('Set up your default agent')).toBe(false);
  });

  it('finishes the invite step when an invite goes out from the dashboard', async () => {
    openDashboard({ withInviteForm: true });
    await expect.poll(dashboardSteps).toContain('Invite your team');
    await cloudAnswers(people(1, ['pending']));
    await page.getByPlaceholder('teammate@company.com').fill('sam@acme.dev');
    await page.getByRole('button', { name: 'Invite', exact: true }).last().click();
    await expect.poll(dashboardSteps).not.toContain('Invite your team');
  });

  it('names a default agent that is not installed and leads to its setting', async () => {
    machine.claudeInstalled = false;
    await dependenciesStore.refreshAgents();
    openDashboard();
    await expect.poll(dashboardSteps).toContain('Set up your default agent');
    await expect
      .element(page.getByText("Claude Code isn't installed on this machine."))
      .toBeVisible();
    await page.getByRole('button', { name: 'Set up', exact: true }).click();
    expect(navigations).toEqual([['settings', { tab: 'clis-models', card: 'default-agent' }]]);
  });

  it('says in onboarding that the agents could not be checked, not that there are none', async () => {
    machine.claudeInstalled = false;
    const detected = ANSWERS['skills.getDetectedAgents'];
    ANSWERS['skills.getDetectedAgents'] = () => ({ success: false, error: 'EACCES' });
    try {
      await dependenciesStore.refreshAgents();
      openOnboarding();
      const agent = page.getByRole('region', { name: 'Set up your default agent' });
      await expect
        .element(agent.getByText("Couldn't check which agents are installed."))
        .toBeVisible();
      expect(agent.getByText('No coding agents found').elements()).toHaveLength(0);

      ANSWERS['skills.getDetectedAgents'] = detected;
      await agent.getByRole('button', { name: 'Retry' }).click();
      await expect.element(agent.getByText('No coding agents found')).toBeVisible();
    } finally {
      ANSWERS['skills.getDetectedAgents'] = detected;
    }
  });

  it('says a check failed instead of asking for the step, and recovers on Retry', async () => {
    machine.githubReachable = false;
    openDashboard();
    const failed = page.getByText("Couldn't check your GitHub connection.");
    await expect.element(failed, { timeout: 15_000 }).toBeVisible();
    expect(page.getByRole('button', { name: 'Connect', exact: true }).elements()).toHaveLength(0);

    machine.githubReachable = true;
    machine.githubConnected = true;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect.poll(dashboardSteps).not.toContain('Connect GitHub');
  }, 30_000);

  it('disappears when no step is left', async () => {
    machine.repos = [{ id: 'r', path: '/work/app', alias: 'app' }];
    machine.githubConnected = true;
    await cloudAnswers({ ...workspace('Acme Engineering'), ...people(2, []) });
    const host = openDashboard();
    // Only the first session is left, and it is the last to go.
    await expect.poll(dashboardSteps).toEqual([FIRST_SESSION]);
    machine.workItems = [{ id: 'w', name: 'Fix the build' }];
    await queryClient.invalidateQueries({ queryKey: ['workItems', 'local'] });
    await expect.poll(() => host.textContent).toBe('');
  });

  it('shows no row while the steps are still being checked', async () => {
    const shown: string[] = [];
    machine.repos = [{ id: 'r', path: '/work/app', alias: 'app' }];
    machine.workItems = [{ id: 'w', name: 'Fix the build' }];
    machine.githubConnected = true;
    await cloudAnswers({ ...workspace('Acme Engineering'), ...people(2, []) });
    const seen = new MutationObserver(() => {
      if (document.querySelector('[data-step-title]')) shown.push(document.body.innerText);
    });
    seen.observe(document.body, { childList: true, subtree: true });
    openDashboard();
    await expect
      .poll(
        () =>
          queryClient.getQueryData(['workItems', 'local']) !== undefined &&
          queryClient.getQueryData(['organizations', 'memberships']) !== undefined &&
          queryClient.isFetching() === 0
      )
      .toBe(true);
    seen.disconnect();
    expect(shown).toEqual([]);
  });
});
