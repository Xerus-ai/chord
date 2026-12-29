import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { shortNameOf } from './_testing/short-name-of';
import { comparablePath, expandShortNames } from './comparable-path';

describe('expandShortNames', () => {
  // The deletion guards compare what this returns: a folder it could not read, passed off as
  // spelled, would not match the registered repository it is, and the repository would go.
  it('fails on a folder it cannot read, and keeps the spelling of one that is gone', () => {
    const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'expand-short-names-')));
    try {
      const unreadable = path.join(root, 'LOOP~1');
      symlinkSync(unreadable, unreadable, 'junction');
      expect(() => expandShortNames(path.join(unreadable, 'app'))).toThrow(/ELOOP/);
      expect(expandShortNames(path.join(root, 'GONE~1', 'app'))).toBe(
        path.join(root, 'GONE~1', 'app')
      );
    } finally {
      removeDirSync(root);
    }
  });
});

describe('comparablePath', () => {
  it.each<[NodeJS.Platform, string, string, boolean]>([
    ['darwin', '/Users/ana/Repo', '/users/ana/repo/', true],
    ['win32', String.raw`C:\Repo`, 'c:/repo', true],
    ['linux', '/home/ana/Repo', '/home/ana/repo', false],
  ])('on %s, %s and %s are one folder: %s', (platform, left, right, same) => {
    expect(comparablePath(left, platform) === comparablePath(right, platform)).toBe(same);
  });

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
