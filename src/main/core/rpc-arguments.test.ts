import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerRPCRouter } from '@shared/ipc/rpc';

/**
 * The real controllers behind the registration main uses, called with values as
 * IPC delivers them. The bugs this catches: a malformed argument reaching a
 * handler, and a schema that refuses a call the app makes, because it forgot an
 * optional property. The MCP procedures are in `mcp/controller-args.test.ts`: no
 * test may load their controller, which writes the user's own agent configs.
 */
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

const { acpController } = await import('./acp/controller');
const { appController } = await import('./app/controller');
const { artifactPagesController } = await import('./artifact-pages/controller');
const { filesController } = await import('./fs/controller');
const { LocalFileSystem } = await import('./fs/impl/local-fs');
const { gitController } = await import('./git/controller');
const { skillsController } = await import('./skills/controller');
const { workspaceRegistry } = await import('./workspaces/workspace-registry');
const { worktreesController } = await import('./worktrees/controller');

type Listener = Parameters<IpcMain['handle']>[1];
const listeners = new Map<string, Listener>();
registerRPCRouter(
  {
    acp: acpController,
    app: appController,
    artifactPages: artifactPagesController,
    fs: filesController,
    git: gitController,
    skills: skillsController,
    worktrees: worktreesController,
  },
  { handle: (channel, listener) => void listeners.set(channel, listener) },
  () => {}
);

/** Electron sends the arguments through a structured clone. */
const call = async (channel: string, ...args: unknown[]): Promise<unknown> =>
  listeners.get(channel)!({} as IpcMainInvokeEvent, ...structuredClone(args));

const LANE = ['p', 'no-such-workspace'];
const COMMIT = { kind: 'commit', sha: 'abc' };
const REMOTE = { name: 'origin', url: '' };
const REMOTE_BRANCH = {
  kind: 'branch',
  branch: { type: 'remote', branch: 'main', remote: REMOTE },
};

let root: string;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-args-'));
  fs.writeFileSync(path.join(root, 'notes.md'), 'hello');
  fs.writeFileSync(path.join(root, 'app.ts'), 'export {}');
  // The file procedures use nothing of a workspace but its file system.
  const workspace = { fs: new LocalFileSystem(root) } as unknown as Awaited<
    ReturnType<typeof workspaceRegistry.acquire>
  >;
  await workspaceRegistry.acquire('files', 'p', async () => ({ workspace }));
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('fs.listFiles on a real directory', () => {
  it('lists with every option the app and the procedure name', async () => {
    const listed = (await call('fs.listFiles', 'p', 'files', '', {
      recursive: true,
      includeHidden: false,
      filter: 'notes',
      maxEntries: 100,
      timeBudgetMs: 3000,
    })) as { data: { entries: { path: string }[] } };
    expect(listed.data.entries.map((entry) => entry.path)).toEqual(['notes.md']);
  });

  it('refuses a filter that is an object', async () => {
    await expect(call('fs.listFiles', 'p', 'files', '', { filter: {} })).rejects.toThrow(
      'argument 3.filter'
    );
  });
});

describe('a malformed call', () => {
  it.each<[string, unknown[], string]>([
    ['fs.readFile', ['p', 'files', { path: 'notes.md' }], 'argument 2'],
    ['fs.watchSetPaths', ['p', 'files', 'notes.md'], 'argument 2'],
    ['git.stageFiles', [...LANE, 'a.txt'], 'argument 2'],
    ['git.getFileAtRef', [...LANE, 'a.txt', ['HEAD']], 'argument 3'],
    ['git.getChangedFiles', [...LANE, { kind: 'commit' }], 'argument 2'],
    ['git.getLog', [...LANE, '20'], 'argument 2'],
    ['git.push', [...LANE, '--all'], 'argument 2'],
    ['git.push', [...LANE, ' --all'], 'argument 2'],
    ['git.push', [...LANE, '\n--all'], 'argument 2'],
    ['git.publishBranch', [...LANE, 'main', '--all'], 'argument 3'],
    ['git.publishBranch', [...LANE, '--all', 'origin'], 'argument 2'],
    ['git.getFileAtRef', [...LANE, 'a.txt', '--stat'], 'argument 3'],
    ['git.getFileDiff', [...LANE, 'a.txt', { kind: 'commit', sha: '--stat' }], 'argument 3.sha'],
    ['git.getLog', [...LANE, 20, 0, 0, '--all'], 'argument 5'],
    ['git.getCommitFiles', [...LANE, '--stat'], 'argument 2'],
    ['git.getCommitFileDiff', [...LANE, '--stat', 'a.txt'], 'argument 2'],
    ['skills.install', ['a-skill'], 'argument 0'],
    ['skills.listProviderCommands', [{ providerId: ['claude'] }], 'argument 0.providerId'],
    ['worktrees.archive', [{ worktreeId: 'none', deleteBranch: 'no' }], '0.deleteBranch'],
    ['worktrees.remove', [{ id: 'none' }], 'argument 0'],
    [
      'acp.respondToPlan',
      [{ workItemId: 'w', artifactId: '', planItemId: 'i', action: 'run' }],
      '0.action',
    ],
    [
      'acp.respondToQuestion',
      [{ workItemId: 'w', requestId: 'r', answers: { q: 'a' } }],
      '0.answers.q',
    ],
    ['app.openIn', [{ app: 'not-an-app', path: '' }], 'argument 0.app'],
    ['app.setWindowChromeTheme', ['sepia'], 'argument 0'],
    ['artifactPages.prepare', [{ artifactId: 'a', theme: 'dark' }], 'argument 0.theme'],
    [
      'artifactPages.prepareVersion',
      [{ artifactId: 'a', versionId: 'v', content: 1, theme: 'chord-dark' }],
      '0.content',
    ],
    [
      'artifactPages.commitTextEdit',
      [{ artifactId: 'a', chordId: '../x', originalText: '', text: '' }],
      '0.chordId',
    ],
  ])('%s refuses %j before its handler runs', async (channel, args, named) => {
    await expect(call(channel, ...args)).rejects.toThrow(
      new RegExp(`^${channel} was called with invalid arguments: .*${named}`)
    );
  });
});

/** Every optional argument given. The ids name nothing, so no handler gets past its lookup. */
describe('a call the types allow reaches its handler', () => {
  const NOT_FOUND = { success: false, error: { type: 'not_found' } };
  const NO_SESSION = { success: false, error: { type: 'no_session' } };

  it.each<[string, unknown[], object]>([
    ['fs.readFile', ['p', 'files', 'notes.md', 100], { data: { content: 'hello' } }],
    [
      'fs.searchFiles',
      [
        'p',
        'files',
        'hello',
        {
          pattern: 'hello',
          filePattern: '*.md',
          maxResults: 5,
          caseSensitive: true,
          fileExtensions: ['md'],
        },
      ],
      { success: true },
    ],
    ['fs.watchSetPaths', [...LANE, ['src'], 'explorer'], NOT_FOUND],
    ['fs.watchStop', [...LANE, 'explorer'], { success: true }],
    ['git.getFileDiff', [...LANE, 'a.txt'], NOT_FOUND],
    ['git.stageFiles', [...LANE, ['-notes.txt']], NOT_FOUND],
    ['git.getFileAtRef', [...LANE, '-notes.txt', 'origin/feat/a-b'], NOT_FOUND],
    ['git.publishBranch', [...LANE, 'feat/a-b', 'origin'], NOT_FOUND],
    ['git.getFileDiff', [...LANE, 'a.txt', { kind: 'staged' }], NOT_FOUND],
    ['git.getChangedFiles', [...LANE, { kind: 'head' }], NOT_FOUND],
    ['git.getChangedFiles', [...LANE, REMOTE_BRANCH], NOT_FOUND],
    ['git.getChangedFiles', [...LANE, { base: REMOTE_BRANCH, head: COMMIT }], NOT_FOUND],
    ['git.getLog', [...LANE, 20], NOT_FOUND],
    [
      'git.getLog',
      [
        ...LANE,
        20,
        0,
        1,
        'origin',
        { kind: 'tag', name: 'v1' },
        { kind: 'branch', branch: { type: 'local', branch: 'main', remote: REMOTE } },
      ],
      NOT_FOUND,
    ],
    [
      'skills.listProviderCommands',
      [{ providerId: 'none', workItemId: undefined, worktreeId: 'none' }],
      { success: true, data: [] },
    ],
    ['skills.create', [{ name: '!', description: 'd', content: 'c' }], { success: false }],
    ['worktrees.list', ['none', { includeArchived: true }], { data: { worktrees: [] } }],
    [
      'worktrees.create',
      [{ workItemId: 'none', title: 't', baseBranch: 'main' }],
      { success: false },
    ],
    ['worktrees.archive', [{ worktreeId: 'none', deleteBranch: true }], { success: false }],
    [
      'acp.respondToPlan',
      [{ workItemId: 'none', artifactId: '', planItemId: 'i', action: 'adjust', feedback: 'f' }],
      { error: { type: 'failed', message: 'Unknown plan' } },
    ],
    ['acp.respondToQuestion', [{ workItemId: 'none', requestId: 'r', answers: null }], NO_SESSION],
    [
      'acp.respondToQuestion',
      [{ workItemId: 'none', requestId: 'r', answers: { q: ['a'] } }],
      NO_SESSION,
    ],
    [
      'app.openIn',
      [{ app: 'terminal', path: '', isRemote: false, sshConnectionId: null }],
      { error: 'Invalid arguments' },
    ],
    ['artifactPages.prepare', [{ artifactId: 'none', theme: 'chord-light' }], NOT_FOUND],
    [
      'artifactPages.prepareRepoFile',
      [{ workItemId: 'none', filePath: 'a.html', worktreeId: 'none', theme: 'chord-dark' }],
      NOT_FOUND,
    ],
    [
      'artifactPages.commitTextEdit',
      [{ artifactId: 'none', chordId: 'e0', originalText: 'a', text: 'b' }],
      { error: { type: 'rejected' } },
    ],
  ])('%s %j', async (channel, args, answer) => {
    expect(await call(channel, ...args)).toMatchObject(answer);
  });
});
