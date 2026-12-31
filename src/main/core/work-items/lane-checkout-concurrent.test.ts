import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  copyGitRemoteFixture,
  createGitRemoteTemplate,
  git,
  removeGitFixture,
} from '@main/core/git/_testing/git-remote-fixture';
import { withWorktreeLock } from '@main/core/git/worktree-lock';
import { restoreLaneCheckout } from '@main/core/worktrees/lane-archive-git';
import { provisionLaneCheckout } from './lane-checkout';
import { removeWorkItemWorktree } from './work-item-worktree-git';

/** Lanes made, removed and restored at the same moment, on real repositories. */
describe('lane checkouts changed at the same time', () => {
  let template: string;
  let root: string;
  let repoDir: string;
  let poolPath: string;

  beforeAll(async () => {
    template = await createGitRemoteTemplate();
  });
  afterAll(() => removeGitFixture(template));

  beforeEach(() => {
    const fixture = copyGitRemoteFixture(template, 'lane-concurrent-');
    root = fixture.root;
    repoDir = fixture.cloneDir;
    poolPath = path.join(root, 'pool');
  });
  afterEach(() => removeGitFixture(root));

  const create = async (branchName: string, repoPath = repoDir) => {
    const made = await provisionLaneCheckout({
      repoPath,
      poolPath,
      request: { kind: 'new', branchName },
    });
    if (!made.success) throw new Error(made.error.message);
    return made.data;
  };
  const headOf = (checkout: string) => git(['rev-parse', '--abbrev-ref', 'HEAD'], checkout);

  it('gives branches with one leaf a folder each', async () => {
    const branches = ['a/x', 'b/x', 'c/x', 'd/x'];
    const lanes = await Promise.all(branches.map((branch) => create(branch)));

    expect(lanes.map((lane) => lane.slug).sort()).toEqual(['x', 'x-2', 'x-3', 'x-4']);
    for (const [i, lane] of lanes.entries()) {
      expect(await headOf(lane.worktreePath)).toBe(branches[i]);
    }
  });

  it('gives two clones that share one worktree folder a folder each', async () => {
    const otherClone = path.join(root, 'other-clone');
    await git(['clone', '-q', path.join(root, 'remote.git'), otherClone], root);

    const lanes = await Promise.all([create('a/x'), create('a/x', otherClone)]);

    expect(lanes.map((lane) => lane.slug).sort()).toEqual(['x', 'x-2']);
  });

  it('nests each lane of one branch leaf in a companion worktree of its own', async () => {
    const companion = { path: path.join(root, 'companion'), appFolder: 'app' };
    fs.mkdirSync(companion.path);
    await git(['init', '-q', '-b', 'main'], companion.path);
    await git(['config', 'user.email', 'test@test.com'], companion.path);
    await git(['config', 'user.name', 'Test'], companion.path);
    fs.writeFileSync(path.join(companion.path, '.gitignore'), 'app/\n');
    await git(['add', '.'], companion.path);
    await git(['commit', '-q', '-m', 'init'], companion.path);

    const lanes = await Promise.all(
      ['a/x', 'b/x'].map((branchName) =>
        provisionLaneCheckout({
          repoPath: repoDir,
          poolPath,
          request: { kind: 'new', branchName },
          companion,
        })
      )
    );

    expect(lanes.map((lane) => (lane.success ? lane.data.slug : lane.error)).sort()).toEqual([
      'x',
      'x-2',
    ]);
  });

  it('removes a lane only once a create on another checkout of the repository is done', async () => {
    const lane = await create('a/gone');
    let creating = true;
    const held = withWorktreeLock({ repoPaths: [repoDir] }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(fs.existsSync(lane.worktreePath)).toBe(true);
      creating = false;
    });

    await removeWorkItemWorktree(lane.worktreePath);

    expect(creating).toBe(false);
    await held;
    expect(fs.existsSync(lane.worktreePath)).toBe(false);
  });

  it('never deadlocks when two callers name the same repositories in opposite order', async () => {
    const other = path.join(root, 'pusher');
    const done: string[] = [];
    const turn = (name: string, repoPaths: string[]) =>
      withWorktreeLock({ repoPaths }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        done.push(name);
      });

    await Promise.all([turn('first', [repoDir, other]), turn('second', [other, repoDir])]);

    expect(done.sort()).toEqual(['first', 'second']);
  });

  it('removes and restores lanes while others are created', async () => {
    const [gone, back] = [await create('a/gone'), await create('a/back')];
    await removeWorkItemWorktree(back.worktreePath);

    const [, refused, made] = await Promise.all([
      removeWorkItemWorktree(gone.worktreePath),
      // As `restoreWorktree` calls it: inside the repository's turn.
      withWorktreeLock({ repoPaths: [repoDir], poolPath }, () =>
        restoreLaneCheckout(repoDir, back.worktreePath, 'a/back')
      ),
      create('a/made'),
    ]);

    expect(refused).toBeNull();
    expect(fs.existsSync(gone.worktreePath)).toBe(false);
    expect(await headOf(back.worktreePath)).toBe('a/back');
    expect(await headOf(made.worktreePath)).toBe('a/made');
  });
});
