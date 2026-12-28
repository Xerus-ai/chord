import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { LocalFileSystem } from '@main/core/fs/impl/local-fs';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { GitService } from './git-service';

/**
 * A git tree may hold a path with a line break, which this host's filesystem
 * may not, so the repository is built from objects and nothing is checked out.
 */
const ODD_PATH = 'odd\nHEAD:a.txt';

describe('GitService file contents at a ref and in the index', () => {
  let repo: string;
  let service: GitService;

  const git = (args: string[], input = ''): string =>
    execFileSync(GIT_EXECUTABLE, args, { cwd: repo, input, encoding: 'utf8' }).trim();

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-file-at-ref-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Chord Test']);
    git(['config', 'core.protectNTFS', 'false']);
    const files = { 'a.txt': 'AAA\n', 'b.txt': 'BBB\n', [ODD_PATH]: 'ODD\n' };
    const entries = Object.entries(files).map(([name, content]) => {
      const blob = git(['hash-object', '-w', '--stdin'], content);
      return `100644 blob ${blob}\t${name}\0`;
    });
    const tree = git(['mktree', '-z'], entries.join(''));
    git(['update-ref', 'refs/heads/main', git(['commit-tree', tree, '-m', 'files'])]);
    git(['read-tree', 'HEAD']);
    const ctx = new LocalExecutionContext({ root: repo });
    service = new GitService(ctx, ctx, new LocalFileSystem(repo));
  });

  afterEach(async () => {
    service.dispose();
    // On Windows the exiting `cat-file` child holds the folder for a moment.
    await vi.waitFor(() => fs.rmSync(repo, { recursive: true, force: true }), { timeout: 10_000 });
  });

  it('reads a path with a line break as itself, and every later file as its own', async () => {
    expect(await service.getFileAtHead(ODD_PATH)).toBe('ODD\n');
    expect(await service.getFileAtHead('b.txt')).toBe('BBB\n');
    expect(await service.getFileAtIndex(ODD_PATH)).toBe('ODD\n');
    expect(await service.getFileAtIndex('b.txt')).toBe('BBB\n');
    expect(await service.getFileAtRef('a.txt', 'main')).toBe('AAA\n');
  });
});
