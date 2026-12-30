/**
 * The setup steps someone cannot finish themselves, or that could not be read
 * (devstation-eu3h.5). The bugs these catch: a member asked for ever to send an
 * invite only the owner can send, an expired session answered with rows whose
 * Retry can only fail, a failed settings read that hides the agent step, a row
 * that vanishes while it is retried, and a local step that waits for a network.
 */
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const CLOUD = import.meta.env.VITE_CLOUD_API_URL;
const ORG = 'org-setup-access';
/** Its own token, so the stand-in server answers this file apart from the others. */
const TOKEN = 'token-setup-access';

const machine = {
  authState: 'signed_in',
  settingsReadable: true,
  settingsAnswer: Promise.resolve(),
  repos: [] as { id: string; path: string; alias: string }[],
};
const missing = (id: string) => ({ id, category: 'agent', status: 'missing' });

const ANSWERS: Record<string, (arg?: unknown) => unknown> = {
  'account.getSession': () => ({
    isSignedIn: true,
    hasAccount: true,
    authState: machine.authState,
    user: { userId: 'user-1', username: 'Dana', email: 'dana@acme.dev', orgId: ORG },
  }),
  'account.getAccessToken': () => TOKEN,
  'account.checkHealth': () => true,
  'app.setWindowChromeTheme': () => undefined,
  'appSettings.getWithMeta': async (key) => {
    if (key === 'defaultAgent') await machine.settingsAnswer;
    if (key === 'defaultAgent' && !machine.settingsReadable) throw new Error('database is locked');
    return { value: key === 'defaultAgent' ? 'claude' : null, defaults: 'claude', overrides: {} };
  },
  'dependencies.probeAll': () => undefined,
  'dependencies.probeCategory': () => undefined,
  'dependencies.getAll': () => ({ claude: missing('claude') }),
  'skills.getDetectedAgents': () => ({ success: true, data: [] }),
  'issues.checkAllConnections': () => ({}),
  'github.getStatus': () => ({ authenticated: true, user: null, tokenSource: null }),
  'repos.getAll': () => ({ success: true, data: { repos: machine.repos } }),
  'workItems.getAll': () => ({ success: true, data: { items: [] } }),
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, arg?: unknown) => {
      const answer = ANSWERS[channel];
      if (!answer) throw new Error(`the screen asked the main process for ${channel}`);
      return answer(arg);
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
const { notifyReposChanged } = await import('@renderer/features/settings/create-repository');
const { DashboardSetup } = await import('@renderer/features/dashboard/dashboard-setup');

async function signedInAs(role: string): Promise<void> {
  const name = "Dana's workspace";
  await fetch(`${CLOUD}/__answers`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({
      'GET /organizations': [{ org_id: ORG, role, name, slug: null, created_at: '' }],
      [`GET /organizations/${ORG}/members`]: [{ user_id: 'user-1' }],
      [`GET /organizations/${ORG}/invites`]: [],
    }),
  });
}

function openDashboard(): void {
  mount(
    <ModalProvider>
      <GithubContextProvider>
        <WorkspaceNavigateContext.Provider value={() => {}}>
          <DashboardSetup onStartSession={() => {}} />
        </WorkspaceNavigateContext.Provider>
      </GithubContextProvider>
    </ModalProvider>,
    queryClient
  );
}

const dashboardSteps = () =>
  [...document.querySelectorAll('[data-step-title]')].map((title) => title.textContent);
const settled = () => expect.poll(() => queryClient.isFetching(), { timeout: 10_000 }).toBe(0);

const AGENT = 'Set up your default agent';
const REPOSITORY = 'Add a repository';
const FIRST_SESSION = 'Start your first work session';

beforeEach(async () => {
  Object.assign(machine, { authState: 'signed_in', settingsReadable: true, repos: [] });
  await signedInAs('owner');
  await dependenciesStore.refreshAgents();
});

afterEach(() => {
  onlineManager.setOnline(true);
  unmountAll();
  queryClient.clear();
});

it('does not ask a member who is alone for the invite and the name only an owner can give', async () => {
  await signedInAs('member');
  openDashboard();
  await expect.poll(dashboardSteps).toContain(REPOSITORY);
  await settled();
  expect(dashboardSteps()).toEqual([AGENT, REPOSITORY, FIRST_SESSION]);
});

it('leaves the workspace steps off the dashboard while the session has expired', async () => {
  machine.authState = 'reauth_required';
  openDashboard();
  await expect.poll(dashboardSteps).toContain(REPOSITORY);
  await settled();
  expect(dashboardSteps()).toEqual([AGENT, REPOSITORY, FIRST_SESSION]);
});

it('says in onboarding to sign in again, with no Retry, while the session has expired', async () => {
  machine.authState = 'reauth_required';
  mount(
    <ThemeProvider>
      <OnboardingView onComplete={() => {}} />
    </ThemeProvider>,
    queryClient
  );
  for (const name of ['Name your workspace', 'Invite your team']) {
    const section = page.getByRole('region', { name });
    await expect.element(section.getByRole('alert')).toHaveTextContent('Sign in again');
    expect(section.getByRole('button', { name: 'Retry' }).elements()).toHaveLength(0);
  }
});

it('says the agent could not be checked when its setting is unreadable, and recovers on Retry', async () => {
  machine.settingsReadable = false;
  openDashboard();
  const agent = page.getByRole('listitem').filter({ hasText: AGENT });
  await expect.element(agent.getByText("Couldn't check")).toBeVisible();

  machine.settingsReadable = true;
  await agent.getByRole('button', { name: 'Retry' }).click();
  await expect.element(agent.getByText("isn't installed on this machine")).toBeVisible();
});

it('keeps the row, saying it is checking, while a failed check is retried', async () => {
  machine.settingsReadable = false;
  openDashboard();
  const agent = page.getByRole('listitem').filter({ hasText: AGENT });
  await expect.element(agent.getByText("Couldn't check")).toBeVisible();

  let answer = () => {};
  machine.settingsAnswer = new Promise<void>((resolve) => (answer = resolve));
  await agent.getByRole('button', { name: 'Retry' }).click();
  await expect.element(agent.getByRole('button', { name: 'Checking…' })).toBeDisabled();
  answer();
  await expect.element(agent.getByRole('button', { name: 'Retry' })).toBeEnabled();
});

it('takes the repository step off when one is added with the network down', async () => {
  openDashboard();
  await expect.poll(dashboardSteps).toContain(REPOSITORY);
  await settled();

  onlineManager.setOnline(false);
  machine.repos = [{ id: 'r', path: '/work/app', alias: 'app' }];
  notifyReposChanged();
  await expect.poll(dashboardSteps).not.toContain(REPOSITORY);
});
