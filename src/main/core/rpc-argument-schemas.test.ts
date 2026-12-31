import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { createRPCController, registerRPCRouter } from '@shared/ipc/rpc';
import { agentSessionsArgSchemas } from './agent-sessions/controller-args';
import { artifactsArgSchemas } from './artifacts/controller-args';
import { chatMessagesArgSchemas } from './chat-messages/controller-args';
import { githubArgSchemas } from './github/controller-args';
import { projectArgSchemas } from './projects/controller-args';
import { pullRequestArgSchemas } from './pull-requests/controller-args';
import { repoSettingsArgSchemas } from './repo-config/controller-args';
import { workItemsArgSchemas } from './work-items/controller-args';

/**
 * The argument tables behind the registration main uses, with handlers that
 * only record what they were given. The bug this catches: a table that forgot
 * an optional property or a value refuses a call the app makes, and one that
 * stopped naming its properties lets a misspelled one through unseen.
 */
const TABLES: Record<string, Record<string, z.ZodType<unknown[]>>> = {
  agentSessions: agentSessionsArgSchemas,
  artifacts: artifactsArgSchemas,
  chatMessages: chatMessagesArgSchemas,
  github: githubArgSchemas,
  projects: projectArgSchemas,
  pullRequests: pullRequestArgSchemas,
  repoSettings: repoSettingsArgSchemas,
  workItems: workItemsArgSchemas,
};

type Listener = Parameters<IpcMain['handle']>[1];
const listeners = new Map<string, Listener>();
const received = (...args: unknown[]) => args;
registerRPCRouter(
  Object.fromEntries(
    Object.entries(TABLES).map(([name, schemas]) => [
      name,
      createRPCController(
        Object.fromEntries(Object.keys(schemas).map((key) => [key, received])),
        schemas
      ),
    ])
  ),
  { handle: (channel, listener) => void listeners.set(channel, listener) },
  () => {}
);
const call = async (channel: string, args: unknown[]): Promise<unknown> =>
  listeners.get(channel)!({} as IpcMainInvokeEvent, ...structuredClone(args));

const SCRIPTS = { setup: 'pnpm i', run: { web: 'pnpm dev' }, test: 'pnpm t', teardown: 'rm x' };
const lane = { workItemId: 'w', worktreeId: 'lane' };

/** One call per shape, with every optional property the procedure's type has. */
const FULL_CALLS: [string, unknown[]][] = [
  ['agentSessions.setChatPermissionMode', [{ workItemId: 'w', mode: null, sessionId: 's' }]],
  ['agentSessions.getChatPermissionMode', [{ workItemId: 'w', sessionId: 's' }]],
  [
    'agentSessions.setChatSessionConfig',
    [{ sessionId: 's', model: null, effort: 'high', fast: true }],
  ],
  ['agentSessions.getTelemetry', [{ sessionId: 's' }]],
  [
    'agentSessions.create',
    [
      {
        ...lane,
        kind: 'terminal',
        agentProviderId: 'claude',
        communication: 'pty',
        externalSessionId: 'e',
        title: 't',
      },
    ],
  ],
  ['agentSessions.createShellTerminal', [{ ...lane, shell: 'bash' }]],
  [
    'agentSessions.createTerminal',
    [{ ...lane, agentProviderId: 'claude', resumeExternalSessionId: 'e' }],
  ],
  ['agentSessions.update', [{ id: 's', title: 't', status: 'done', externalSessionId: 'e' }]],
  [
    'artifacts.create',
    [{ workItemId: 'w', filePath: 'a.md', name: 'a', type: 'markdown', content: '# A' }],
  ],
  ['artifacts.searchAll', [{ query: 'plan', limit: 5 }]],
  ['artifacts.delete', [{ id: 'a' }]],
  ['artifacts.updateStatus', [{ id: 'a', status: 'draft' }]],
  ['artifacts.readFileContent', [{ filePath: 'a.md', workItemId: 'w' }]],
  ['artifacts.listComments', [{ artifactId: 'a' }]],
  [
    'artifacts.addComment',
    [{ artifactId: 'a', body: 'b', parentCommentId: null, anchorKey: 'k', anchorText: 't' }],
  ],
  ['artifacts.resolveComment', [{ commentId: 'c' }]],
  ['artifacts.watchFile', [{ artifactId: 'a', workItemId: 'w' }]],
  ['artifacts.watchSourceDrift', [{ workItemId: 'w' }]],
  [
    'artifacts.saveVersion',
    [{ artifactId: 'a', content: 'c', trigger: 'manual', label: 'v1', baseVersion: 1 }],
  ],
  ['artifacts.restoreVersion', [{ artifactId: 'a', versionId: 'v', baseVersion: 1 }]],
  ['chatMessages.getMessages', ['w', { sessionId: 's', withoutTurns: true }]],
  ['chatMessages.searchAll', [{ query: 'plan', limit: 5 }]],
  [
    'chatMessages.sendToAgent',
    [{ workItemId: 'w', content: 'c', senderName: 'n', sessionId: 's', agentProviderId: 'p' }],
  ],
  [
    'chatMessages.postToThread',
    [{ workItemId: 'w', sessionId: 's', content: 'c', senderName: 'n' }],
  ],
  ['chatMessages.getTimelineTurns', [{ ...lane, afterTimestamp: 1, sessionId: 's' }]],
  ['chatMessages.stopAgent', ['w', { sessionId: 's' }]],
  [
    'github.createRepository',
    [{ name: 'n', owner: 'o', description: 'd', isPrivate: true, visibility: 'private' }],
  ],
  [
    'github.initializeProject',
    [{ targetPath: '/p', name: 'n', description: 'd', connectionId: 'c' }],
  ],
  ['github.createNewProject', [{ name: 'n', owner: 'o', isPrivate: false, description: 'd' }]],
  ['projects.createLocalProject', [{ id: 'p', path: '/p', name: 'n', initGitRepository: true }]],
  [
    'projects.createSshProject',
    [{ id: 'p', name: 'n', path: '/p', connectionId: 'c', initGitRepository: false }],
  ],
  [
    'projects.updateProjectSettings',
    [
      'p',
      {
        baseBranch: 'main',
        remote: 'origin',
        filesToCopy: ['.env'],
        shellSetup: 'nvm use',
        tmux: true,
        runMode: 'perWorktree',
        scripts: SCRIPTS,
      },
    ],
  ],
  ['pullRequests.getPullRequestCheckout', [{ owner: 'o', repo: 'r', number: 1, repoId: null }]],
  ['pullRequests.searchAll', [{ query: 'fix', limit: 5 }]],
  [
    'pullRequests.listPullRequests',
    [
      'p',
      {
        limit: 10,
        offset: 0,
        searchQuery: 'fix',
        filters: {
          status: 'open',
          authorUserIds: ['u'],
          labelNames: ['bug'],
          assigneeUserIds: ['u'],
        },
        sort: 'newest',
        repositoryUrl: 'https://github.com/o/r',
      },
    ],
  ],
  [
    'pullRequests.createPullRequest',
    [{ repositoryUrl: 'u', head: 'h', base: 'b', title: 't', body: 'b', draft: true }],
  ],
  ['pullRequests.mergePullRequest', ['u', 1, { strategy: 'merge', commitHeadOid: 'abc' }]],
  [
    'repoSettings.updateJustMe',
    [
      {
        repoId: 'r',
        patch: {
          baseBranch: null,
          agentStart: null,
          keepLocalBaseUpToDate: true,
          worktreeFolder: '/w',
          worktreeSources: { claudeCode: null, other: null },
          hideWorktreeReview: false,
          scripts: SCRIPTS,
          gitAi: {
            agent: 'claude',
            model: null,
            instructions: { commit: 'c', pr: 'p' },
            prDefaults: { draft: true, useTemplate: true, openAfterCreate: false },
          },
          companionRepo: { path: '/c', appFolder: 'app' },
        },
      },
    ],
  ],
  [
    'repoSettings.writeTeamFile',
    [
      {
        repoId: 'r',
        patch: {
          baseBranch: 'main',
          filesToCopy: ['.env'],
          shellSetup: null,
          runMode: null,
          scripts: SCRIPTS,
        },
      },
    ],
  ],
  [
    'workItems.create',
    [
      {
        id: 'i',
        name: 'n',
        repoId: 'r',
        repoPath: '/r',
        repoAlias: 'a',
        baseRef: 'main',
        existingBranch: 'feat/x',
        pullRequest: {
          number: 1,
          headRef: 'h',
          headOwner: 'o',
          headCloneUrl: null,
          maintainerCanModify: true,
          baseRemote: 'origin',
        },
        trackRemoteBranch: { remote: 'origin', branch: 'b' },
        ticket: { provider: 'github', id: '1', url: null, title: null },
        status: 'todo',
        agentProvider: 'claude',
      },
    ],
  ],
  ['workItems.previewBranchName', [{ name: 'n', workItemId: 'w' }]],
  ['workItems.retryProvision', ['w', { allowLocalCopy: true }]],
  [
    'workItems.update',
    [
      {
        id: 'w',
        name: 'n',
        status: 's',
        agentProvider: 'claude',
        effort: 'high',
        model: null,
        branchName: 'b',
        prNumber: null,
        prUrl: null,
      },
    ],
  ],
];

/** The calls whose arguments are a plain list, the optional last one given. */
const LIST_CALLS: [string, unknown[]][] = [
  ['agentSessions.getAll', ['w']],
  ['agentSessions.resume', ['s']],
  ['artifacts.get', ['a']],
  ['chatMessages.getMessage', ['w', 'm']],
  ['chatMessages.getFirstHumanMessage', ['w']],
  ['github.storeToken', ['t']],
  ['github.deleteRepository', ['o', 'r']],
  ['github.validateRepoName', ['n', 'o']],
  ['github.checkRepositoryExists', ['o', 'r']],
  ['github.cloneRepository', ['u', '/p', 'c']],
  ['projects.deleteProject', ['p']],
  ['projects.getLocalProjectPathStatus', ['/p']],
  ['projects.getSshProjectPathStatus', ['/p', 'c']],
  ['projects.updateProjectConnection', ['p', 'c']],
  ['pullRequests.getFilterOptions', ['p']],
  ['pullRequests.refreshPullRequest', ['u', 1]],
  ['pullRequests.syncChecks', ['u', 'abc']],
  ['pullRequests.cancelSync', ['p']],
  ['pullRequests.getChecksForWorkItem', ['w', 'lane']],
  ['pullRequests.getLanePullRequests', ['w']],
  ['repoSettings.get', ['r']],
  ['workItems.remove', ['w']],
  ['workItems.getGitStatus', ['w', 'lane']],
  ['workItems.revertFile', ['w', 'a.txt']],
  ['workItems.listRepoFiles', ['w']],
  ['workItems.getGitLog', ['w', 20, 'lane']],
  ['workItems.getFileDiff', ['w', 'a.txt', 'lane']],
  ['workItems.writeRepoFile', ['w', 'a.txt', 'text', 'lane']],
  ['workItems.getSidebarSummaries', [['w']]],
  ['workItems.commitAndPush', ['w', 'message', 'lane']],
];

describe('the arguments of a checked call', () => {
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
    await expect(call(channel, misspelled)).rejects.toThrow(/invalid arguments: .*nmae/);
  });

  it.each(LIST_CALLS)('%s refuses an object where it takes a value', async (channel, args) => {
    const last = [...args.slice(0, -1), { $ne: '' }];
    await expect(call(channel, last)).rejects.toThrow(`argument ${args.length - 1}`);
  });

  it.each<[string, string[], (value: string) => unknown[]]>([
    ['agentSessions.create', ['chat', 'terminal'], (kind) => [{ workItemId: 'w', kind }]],
    [
      'agentSessions.create',
      ['acp', 'pty'],
      (communication) => [{ workItemId: 'w', kind: 'chat', communication }],
    ],
    [
      'artifacts.create',
      ['markdown', 'mdx', 'text', 'image', 'document', 'web', 'prototype'],
      (type) => [{ workItemId: 'w', filePath: 'f', name: 'n', type }],
    ],
    [
      'artifacts.updateStatus',
      ['draft', 'in_review', 'approved', 'built'],
      (status) => [{ id: 'a', status }],
    ],
    [
      'artifacts.saveVersion',
      ['manual', 'auto', 'agent_milestone'],
      (trigger) => [{ artifactId: 'a', content: 'c', trigger, baseVersion: 1 }],
    ],
    [
      'github.createRepository',
      ['public', 'private'],
      (visibility) => [{ name: 'n', owner: 'o', visibility }],
    ],
    [
      'pullRequests.listPullRequests',
      ['open', 'closed', 'merged', 'all', 'not-open'],
      (status) => ['p', { filters: { status } }],
    ],
    [
      'pullRequests.listPullRequests',
      ['newest', 'oldest', 'recently-updated'],
      (sort) => ['p', { sort }],
    ],
    [
      'pullRequests.mergePullRequest',
      ['merge', 'squash', 'rebase'],
      (strategy) => ['u', 1, { strategy }],
    ],
  ])('%s takes each of %j and nothing else', async (channel, values, argsWith) => {
    for (const value of values) {
      expect(await call(channel, argsWith(value))).toEqual(argsWith(value));
    }
    await expect(call(channel, argsWith('other'))).rejects.toThrow('invalid arguments');
  });
});
