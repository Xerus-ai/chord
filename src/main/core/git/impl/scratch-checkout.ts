import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { LocalFileSystem } from '@main/core/fs/impl/local-fs';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { GitService } from './git-service';

/**
 * A real repository for tests: `a.txt`, `b.txt` and `café.txt` committed, and
 * a second commit to `b.txt` its remote does not have yet.
 */
export function createScratchCheckout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-scratch-checkout-'));
  const remote = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  const git = (...args: string[]): string =>
    execFileSync(GIT_EXECUTABLE, args, { cwd: repo, encoding: 'utf8' });
  const file = (name: string) => path.join(repo, name);

  execFileSync(GIT_EXECUTABLE, ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync(GIT_EXECUTABLE, ['init', '-q', '-b', 'main', repo]);
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Chord Test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  for (const name of ['a.txt', 'b.txt', 'café.txt']) fs.writeFileSync(file(name), 'base\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('remote', 'add', 'origin', remote.replaceAll(path.sep, '/'));
  git('push', '-q', '-u', 'origin', 'main');
  fs.writeFileSync(file('b.txt'), 'base\nsecond\n');
  git('commit', '-q', '-am', 'second');
  const ctx = new LocalExecutionContext({ root: repo });
  const service = new GitService(ctx, ctx, new LocalFileSystem(repo));

  return {
    root,
    repo,
    service,
    git,
    file,
    lines: (name: string) => fs.readFileSync(file(name), 'utf8').trim(),
    status: () => git('-c', 'core.quotepath=false', 'status', '--porcelain').trimEnd(),
    dispose: () => {
      service.dispose();
      removeDirSync(root);
    },
  };
}
