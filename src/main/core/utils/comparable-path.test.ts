import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { comparablePath } from './comparable-path';

/** The 8.3 name Windows gives `folder` (`C:\\Users\\RUNNER~1`), as cmd.exe spells it. */
function shortNameOf(folder: string): string {
  const result = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${folder}") do @echo %~sI`], {
    encoding: 'utf8',
    windowsVerbatimArguments: true,
  });
  if (result.status !== 0) throw new Error(`cmd.exe: ${result.stderr}`);
  return result.stdout.trim();
}

describe('comparablePath', () => {
  // git prints a worktree's long path whatever spelling it was added under. A registered
  // repository that did not match its own long path would lose the guard that keeps Chord from
  // deleting it (work-item-crud.ts, delete-worktree.ts).
  it.runIf(process.platform === 'win32')('matches a folder with its Windows short name', () => {
    const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'comparable-path-')));
    try {
      const folder = path.join(root, 'a repository with a long name');
      mkdirSync(folder);
      const short = shortNameOf(folder);
      expect(short).toContain('~');
      expect(comparablePath(short)).toBe(comparablePath(folder));
      // A lane whose folder was removed outside git still compares by its parent.
      expect(comparablePath(path.join(short, 'gone', 'lane'))).toBe(
        comparablePath(path.join(folder, 'gone', 'lane'))
      );
    } finally {
      removeDirSync(root);
    }
  });

  it('keeps a Windows path recorded elsewhere as it is spelled', () => {
    expect(comparablePath('Q:\\None\\LANE~1\\App', 'win32')).toBe('q:\\none\\lane~1\\app');
  });
});
