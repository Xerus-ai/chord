import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type * as RpcModule from '@shared/ipc/rpc';
import { registerRPCRouter } from '@shared/ipc/rpc';

/**
 * The argument tables that sit inside the controllers, behind the registration
 * main uses. `rpc-argument-schemas.test.ts` has the tables with a file of their
 * own. The bugs this catches: a table that refuses a call the app makes, because
 * it forgot an optional property or a value, and one that lets a misspelled
 * property or an object through to a handler.
 *
 * No handler runs, because some write the user's settings and credentials:
 * `createRPCController` keeps each table and swaps its handlers for ones that
 * only return what they were given.
 */
vi.mock('@shared/ipc/rpc', async (importOriginal) => {
  const rpc = await importOriginal<typeof RpcModule>();
  const received = (...args: unknown[]) => args;
  return {
    ...rpc,
    createRPCController: (handlers: object, schemas: never) =>
      rpc.createRPCController(
        Object.fromEntries(Object.keys(handlers).map((key) => [key, received])),
        schemas
      ),
  };
});
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return {
    ...electronWithTestKeychain(),
    app: { getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  };
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { agentCatalogController } = await import('./agent-catalog/controller');
const { artifactFilesController } = await import('./artifact-files/controller');
const { chatHistoryController } = await import('./chat-history/controller');
const { checkpointsController } = await import('./checkpoints/controller');
const { confluenceController } = await import('./confluence/controller');
const { createFromController } = await import('./create-from/controller');
const { dependenciesController } = await import('./dependencies/controller');
const { editorBufferController } = await import('./editor/controller');
const { feedbackController } = await import('./feedback/controller');
const { gitAiController } = await import('./git-ai/controller');
const { issueController } = await import('./issues/controller');
const { jiraController } = await import('./jira/controller');
const { laneRunsController } = await import('./lane-runs/controller');
const { linearController } = await import('./linear/controller');
const { notificationPreferencesController } = await import('./notification-preferences/controller');
const { openRouterController } = await import('./openrouter/controller');
const { providerUsageController } = await import('./provider-usage/controller');
const { reposController } = await import('./repos/controller');
const { repositoryController } = await import('./repository/controller');
const { sessionImportController } = await import('./session-import/controller');
const { appSettingsController } = await import('./settings/controller');
const { providerSettingsController } = await import('./settings/provider-settings-controller');
const { soloController } = await import('./solo/controller');
const { telemetryController } = await import('./telemetry/controller');
const { viewStateController } = await import('./view-state/controller');
const { workItemTicketsController } = await import('./work-items/tickets-controller');
const { worktreeSourcesController } = await import('./worktree-sources/controller');

type Listener = Parameters<IpcMain['handle']>[1];
const listeners = new Map<string, Listener>();
registerRPCRouter(
  {
    agentCatalog: agentCatalogController,
    artifactFiles: artifactFilesController,
    chatHistory: chatHistoryController,
    checkpoints: checkpointsController,
    confluence: confluenceController,
    createFrom: createFromController,
    dependencies: dependenciesController,
    editorBuffer: editorBufferController,
    feedback: feedbackController,
    gitAi: gitAiController,
    issues: issueController,
    jira: jiraController,
    laneRuns: laneRunsController,
    linear: linearController,
    notificationPreferences: notificationPreferencesController,
    openRouter: openRouterController,
    providerUsage: providerUsageController,
    repos: reposController,
    repository: repositoryController,
    sessionImport: sessionImportController,
    appSettings: appSettingsController,
    providerSettings: providerSettingsController,
    solo: soloController,
    telemetry: telemetryController,
    viewState: viewStateController,
    workItemTickets: workItemTicketsController,
    worktreeSources: worktreeSourcesController,
  },
  { handle: (channel, listener) => void listeners.set(channel, listener) },
  () => {}
);
const call = async (channel: string, args: unknown[]): Promise<unknown> =>
  listeners.get(channel)!({} as IpcMainInvokeEvent, ...structuredClone(args));

const LOCAL_FILE = { source: 'local', artifactId: 'a', versionId: 'v' };
const REPO_FILE = { source: 'repo', workItemId: 'w', filePath: 'a.pdf', worktreeId: 'lane' };
const CLOUD_FILE = {
  source: 'cloud',
  workItemId: 'w',
  artifactId: 'a',
  name: 'a.pdf',
  versionId: 'v',
};
const ISSUE_QUERY = {
  limit: 20,
  projectId: 'p',
  projectPath: '/p',
  remote: 'origin',
  repositoryUrl: 'https://github.com/o/r',
};
const ATLASSIAN = { siteUrl: 'https://x.atlassian.net', email: 'a@b.c', token: 't' };
const GENERATE = { workItemId: 'w', worktreeId: 'lane', requestId: 'r' };
const RUN = { laneId: 'lane', scriptId: 'web' };

/** One call per shape, with every optional property the procedure's type has. */
const FULL_CALLS: [string, unknown[]][] = [
  ['agentCatalog.get', [{ providerId: 'claude', sessionId: 's' }]],
  ['agentCatalog.refresh', [{ providerId: 'codex', sessionId: 's' }]],
  ['artifactFiles.prepare', [LOCAL_FILE]],
  ['artifactFiles.open', [REPO_FILE]],
  ['artifactFiles.saveCopy', [CLOUD_FILE]],
  ['chatHistory.resetToTurn', [{ workItemId: 'w', turnId: 't' }]],
  ['chatHistory.forkToNewTab', [{ workItemId: 'w', turnId: 't' }]],
  ['chatHistory.forkToNewWorktree', [{ workItemId: 'w', turnId: 't' }]],
  ['checkpoints.revert', [{ workItemId: 'w', checkpointId: 'c' }]],
  ['confluence.saveCredentials', [ATLASSIAN]],
  [
    'confluence.publishArtifact',
    [{ artifactId: 'a', documentHtml: '<p>', overwriteRemoteEdits: true }],
  ],
  ['confluence.getStatus', [{ artifactId: 'a', documentHtml: '<p>' }]],
  ['createFrom.listPullRequests', [{ repoId: 'r', searchTerm: 'fix' }]],
  [
    'feedback.submitFeedback',
    [
      {
        content: 'c',
        attachments: [{ fileName: 'a.png', mimeType: 'image/png', data: new ArrayBuffer(2) }],
      },
    ],
  ],
  ['gitAi.getSettings', [{ repoId: 'r' }]],
  ['gitAi.getSettings', [{ repoId: null }]],
  ['gitAi.getAgentStatus', [{ agent: 'claude' }]],
  ['gitAi.generateCommitMessage', [GENERATE]],
  ['gitAi.generatePullRequest', [GENERATE]],
  ['gitAi.cancel', [{ requestId: 'r' }]],
  ['gitAi.getPullRequestDefaults', [{ workItemId: 'w', worktreeId: 'lane' }]],
  ['issues.listIssues', ['github', ISSUE_QUERY]],
  ['issues.searchIssues', ['linear', { ...ISSUE_QUERY, searchTerm: 'fix' }]],
  ['issues.getIssue', [{ provider: 'github', owner: 'o', repo: 'r', number: 1 }]],
  ['issues.getIssue', [{ provider: 'linear', key: 'ABC-1' }]],
  ['issues.getIssue', [{ provider: 'jira', key: 'ABC-1' }]],
  ['jira.saveCredentials', [ATLASSIAN]],
  ['laneRuns.start', [RUN]],
  ['laneRuns.stop', [RUN]],
  ['laneRuns.restart', [RUN]],
  [
    'notificationPreferences.update',
    [{ notificationType: 'mention', inApp: true, desktop: false, sound: true }],
  ],
  ['openRouter.generateTeamPulse', [{ orgId: 'org_1-a' }]],
  [
    'providerSettings.updateItem',
    [
      'claude',
      {
        cli: 'claude',
        resumeFlag: '--resume',
        defaultArgs: ['-v'],
        autoApproveFlag: '--yes',
        initialPromptFlag: '-p',
        sessionIdFlag: '--session',
        extraArgs: '--fast',
        env: { KEY: 'value' },
      },
    ],
  ],
  ['providerUsage.get', [{ providerId: 'claude' }]],
  ['providerUsage.refresh', [{ providerId: 'codex' }]],
  ['repos.getAll', [{ includeArchived: true }]],
  ['repos.create', [{ path: '/r', alias: 'r' }]],
  ['repos.init', [{ path: '/r', alias: 'r' }]],
  ['repos.setArchived', [{ id: 'r', archived: true }]],
  ['repos.setIcon', [{ id: 'r', icon: { type: 'letter' } }]],
  ['repos.detectIcon', [{ id: 'r' }]],
  [
    'sessionImport.importSession',
    [{ workItemId: 'w', worktreeId: 'lane', providerId: 'codex', providerSessionId: 's' }],
  ],
  ['solo.release', [{ repoId: 'r', discardRootChanges: true }]],
  ['solo.release', [{ laneId: 'lane', discardRootChanges: false }]],
  ['solo.restartRun', [RUN]],
  ['telemetry.capture', [{ event: 'app_started', properties: { count: 1 } }]],
  [
    'workItemTickets.addTicket',
    [{ workItemId: 'w', ticketId: '1', ticketUrl: 'https://t', ticketProvider: 'jira' }],
  ],
  [
    'worktreeSources.adopt',
    [
      {
        repoId: 'r',
        path: '/w',
        name: 'n',
        sessions: [{ providerId: 'claude', providerSessionId: 's' }],
      },
    ],
  ],
  ['worktreeSources.pointLaneAtFolder', [{ laneId: 'lane', path: '/w' }]],
];

/** The calls whose arguments are a plain list, the optional last one given. */
const LIST_CALLS: [string, unknown[]][] = [
  ['checkpoints.list', ['w', 'lane']],
  ['createFrom.listBranches', ['r']],
  ['createFrom.readGitHubRepository', ['r']],
  ['dependencies.getAll', ['ssh-1']],
  ['dependencies.get', ['git', 'ssh-1']],
  ['dependencies.getByCategory', ['core', 'ssh-1']],
  ['dependencies.probe', ['claude', 'ssh-1']],
  ['dependencies.probeAll', ['ssh-1']],
  ['dependencies.probeCategory', ['agent', 'ssh-1']],
  ['dependencies.install', ['gh', 'ssh-1']],
  ['dependencies.updateAgent', ['claude']],
  ['editorBuffer.saveBuffer', ['p', 'ws', 'a.txt', 'text']],
  ['editorBuffer.clearBuffer', ['p', 'ws', 'a.txt']],
  ['editorBuffer.listBuffers', ['p', 'ws']],
  ['gitAi.getRepoSettings', ['r']],
  ['issues.checkConnection', ['jira']],
  ['laneRuns.get', ['lane']],
  ['laneRuns.runTest', ['lane']],
  ['laneRuns.stopTest', ['lane']],
  ['linear.saveToken', ['t']],
  ['openRouter.saveKey', ['k']],
  ['providerSettings.getItem', ['claude']],
  ['providerSettings.getItemWithMeta', ['claude']],
  ['providerSettings.resetItem', ['claude']],
  ['repos.remove', ['r']],
  ['repository.getBranches', ['p']],
  ['repository.getLocalBranches', ['p', 'ws']],
  ['repository.getRemoteBranches', ['p', 'ws']],
  ['repository.getRemotes', ['p']],
  ['repository.addRemote', ['p', 'origin', 'u']],
  ['repository.renameBranch', ['p', 'old', 'new']],
  ['repository.fetch', ['p', 'ws']],
  ['repository.fetchPrForReview', ['p', 1, 'head', 'u', true]],
  ['sessionImport.listForWorkItem', ['w']],
  ['appSettings.get', ['theme']],
  ['appSettings.getWithMeta', ['theme']],
  ['appSettings.reset', ['theme']],
  ['appSettings.resetField', ['artifacts', 'enabled']],
  ['solo.getState', ['r']],
  ['solo.soloLane', ['lane']],
  ['solo.leaveQueue', ['lane']],
  ['solo.sync', ['lane']],
  ['solo.runTest', ['lane']],
  ['telemetry.setEnabled', [false]],
  ['telemetry.identify', ['name']],
  ['viewState.get', ['k']],
  ['viewState.del', ['k']],
  ['workItemTickets.getTickets', ['w']],
  ['workItemTickets.removeTicket', ['t']],
  ['worktreeSources.listFolderSessions', ['/w']],
  ['worktreeSources.hideReview', ['r']],
];

describe('the arguments of a call checked inside its controller', () => {
  it.each([...FULL_CALLS, ...LIST_CALLS])(
    '%s passes a full call on as sent',
    async (channel, args) => {
      expect(await call(channel, args)).toEqual(args);
    }
  );

  it.each(FULL_CALLS)('%s refuses a property it does not take', async (channel, args) => {
    const misspelled = args.map((arg) =>
      typeof arg === 'object' ? { ...(arg as object), nmae: 'x' } : arg
    );
    await expect(call(channel, misspelled)).rejects.toThrow(/invalid arguments: /);
  });

  it.each(LIST_CALLS)('%s refuses an object where it takes a value', async (channel, args) => {
    const last = [...args.slice(0, -1), { $ne: '' }];
    await expect(call(channel, last)).rejects.toThrow(`argument ${args.length - 1}`);
  });

  it.each<[string, unknown[]]>([
    ['repos.getAll', []],
    ['repository.fetch', ['p']],
    ['dependencies.getAll', []],
    ['checkpoints.list', ['w']],
    ['feedback.submitFeedback', [{ content: 'c' }]],
    ['artifactFiles.open', [{ source: 'local', artifactId: 'a' }]],
    ['issues.listIssues', ['github', {}]],
    ['providerSettings.updateItem', ['claude', {}]],
  ])('%s takes a call without its optional part', async (channel, args) => {
    const sent = (await call(channel, args)) as unknown[];
    expect(sent.filter((arg) => arg !== undefined)).toEqual(args);
  });

  it.each<[string, unknown[], string]>([
    ['repos.setIcon', [{ id: 'r', icon: { type: 'image', data: 'data:x' } }], 'argument 0.icon'],
    ['repos.setIcon', [{ id: 'r', icon: { type: 'lucide', key: 'no-icon' } }], '0.icon.key'],
    ['solo.release', [{ discardRootChanges: true }], 'argument 0'],
    ['openRouter.generateTeamPulse', [{ orgId: '../admin' }], 'argument 0.orgId'],
    ['openRouter.generateTeamPulse', [{ orgId: 'org/../x' }], 'argument 0.orgId'],
    ['dependencies.install', ['curl'], 'argument 0'],
    ['dependencies.getByCategory', ['other'], 'argument 0'],
    ['telemetry.capture', [{ event: 'made_up' }], 'argument 0.event'],
    ['issues.getIssue', [{ provider: 'trello', key: 'A-1' }], 'argument 0.provider'],
    ['feedback.submitFeedback', [{ content: 'c', attachments: [{ fileName: 'a' }] }], '0.att'],
    ['confluence.clearCredentials', ['extra'], 'argument list'],
    ['appSettings.getAll', ['extra'], 'argument list'],
  ])('%s refuses %j', async (channel, args, named) => {
    await expect(call(channel, args)).rejects.toThrow(named);
  });
});

describe('appSettings.update, whose value is checked by its key', () => {
  it('passes a value that fits its key', async () => {
    const args = ['browserPreview', { enabled: true }];
    expect(await call('appSettings.update', args)).toEqual(args);
  });

  it('names the field of a value that does not fit', async () => {
    await expect(
      call('appSettings.update', ['browserPreview', { enabled: 'yes' }])
    ).rejects.toThrow('argument 1.enabled');
  });

  it('refuses a value that fits another key, and a key there is not', async () => {
    await expect(call('appSettings.update', ['teamPulse', { enabled: true }])).rejects.toThrow(
      'argument 1.model'
    );
    await expect(call('appSettings.update', ['nothing', {}])).rejects.toThrow('argument 0');
  });
});
