import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { describeUnreadableCause } from './describe-unreadable-cause';

const execFileAsync = promisify(execFile);

const LOCKED =
  'another Git process is using the repository. Wait for it to finish; if none is running, delete the leftover .lock file in its .git folder.';
const PERMISSION =
  'your user account is not allowed to read it. Check who owns the folder and its permissions.';
const NOT_A_REPOSITORY =
  'the folder is not in a Git repository. If its repository was moved or renamed, put it back where it was.';
const UNEXPECTED =
  'Git failed for a reason Chord does not recognize. Run "git status" in the folder to see what Git reports.';

/** The error a real command fails with, as the sidebar's git reads catch it. */
async function failureOf(
  file: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {}
): Promise<unknown> {
  try {
    await execFileAsync(file, args, { cwd, env: { ...process.env, ...env } });
  } catch (error) {
    return error;
  }
  throw new Error(`${file} ${args.join(' ')} was expected to fail`);
}

describe('describeUnreadableCause', () => {
  let root: string;
  let repo: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-unreadable-cause-'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    execFileSync(GIT_EXECUTABLE, ['init', '-q', '-b', 'main'], { cwd: repo });
  });

  afterEach(() => {
    removeDirSync(root);
  });

  it('names a lock another git process holds', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(repo, '.git', 'index.lock'), '');
    const error = await failureOf(GIT_EXECUTABLE, ['add', 'a.txt'], repo);

    expect(describeUnreadableCause(repo, error)).toBe(LOCKED);
  });

  it('reads a repository another user owns as a permission problem', async () => {
    const error = await failureOf(GIT_EXECUTABLE, ['symbolic-ref', 'HEAD'], repo, {
      // Git's own switch for its ownership check; the empty config drops a safe.directory exception.
      GIT_TEST_ASSUME_DIFFERENT_OWNER: '1',
      GIT_CONFIG_GLOBAL: path.join(root, 'no-config'),
      GIT_CONFIG_NOSYSTEM: '1',
    });

    expect(describeUnreadableCause(repo, error)).toBe(PERMISSION);
  });

  // Root passes every permission check, so these three are the errors as node and git give them.
  it.each([
    ['EACCES from node', { code: 'EACCES' }],
    ['EPERM from node', { code: 'EPERM' }],
    [
      'a file git may not open',
      { code: 128, stderr: "fatal: unable to access '.git/config': Permission denied\n" },
    ],
  ])('names a permission problem: %s', (_name, fields) => {
    const error = Object.assign(new Error('Command failed: git symbolic-ref'), fields);

    expect(describeUnreadableCause(repo, error)).toBe(PERMISSION);
  });

  it('says git is missing when the program is not there', async () => {
    const error = await failureOf(path.join(root, 'no-git-here'), ['status'], repo);

    expect(describeUnreadableCause(repo, error)).toBe(
      'Git was not found on this computer. Install Git, then restart Chord.'
    );
  });

  it('does not blame git when the folder is what is missing', async () => {
    const gone = path.join(root, 'gone');
    const error = await failureOf(GIT_EXECUTABLE, ['status'], gone);

    expect(describeUnreadableCause(gone, error)).toBe('the checkout folder is missing.');
  });

  it('keeps "not a repository" apart from an unreadable config git only warns about', async () => {
    const error = Object.assign(new Error('Command failed: git symbolic-ref'), {
      code: 128,
      stderr:
        "warning: unable to access '/home/x/.config/git/config': Permission denied\n" +
        'fatal: not a git repository (or any of the parent directories): .git\n',
    });

    expect(describeUnreadableCause(repo, error)).toBe(NOT_A_REPOSITORY);
  });

  it('gives any other failure a plain sentence, even when the path reads like a cause', async () => {
    const named = path.join(root, 'Permission denied, not a git repository');
    fs.mkdirSync(named);
    execFileSync(GIT_EXECUTABLE, ['init', '-q', '-b', 'main'], { cwd: named });
    const error = await failureOf(
      GIT_EXECUTABLE,
      ['-C', named, 'rev-parse', '--verify', 'no-such-ref'],
      root
    );

    expect(describeUnreadableCause(named, error)).toBe(UNEXPECTED);
  });

  it('describes a thrown value that is not an error', () => {
    expect(describeUnreadableCause(repo, 'fatal: boom')).toBe(UNEXPECTED);
  });
});
