import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { CAN_DENY_FOLDER, denyFolder } from './_testing/deny-folder';
import { isPathInside, isRealPathInside, relativeInside, resolvesInside } from './path-containment';

const win = String.raw;

/**
 * Longer than any filesystem's name limit. Linux reports ENAMETOOLONG for it
 * and Windows ENOENT, as for a file not there yet, so inside the root the
 * answer differs by system; no file can exist under it either way.
 */
const TOO_LONG = 'x'.repeat(5000);

/** One table for every caller: which platform folds case, and what `..` means in a name. */
describe('relativeInside', () => {
  it.each<[string, NodeJS.Platform, string, string, string | null]>([
    ['a file below the root', 'linux', '/work/repo', '/work/repo/docs/a.md', 'docs/a.md'],
    ['the root itself', 'linux', '/work/repo', '/work/repo/', ''],
    [
      'a name that starts with two dots',
      'linux',
      '/work/repo',
      '/work/repo/..notes.md',
      '..notes.md',
    ],
    ['a climb out of the root', 'linux', '/work/repo', '/work/repo/../other/a.md', null],
    ['the parent', 'linux', '/work/repo', '/work', null],
    ['a sibling sharing the prefix', 'linux', '/work/repo', '/work/repo2/a.md', null],
    ['anything, for the filesystem root', 'linux', '/', '/etc/hosts', 'etc/hosts'],
    ['another case on Linux', 'linux', '/work/Repo', '/work/repo/a.md', null],
    ['another case on macOS', 'darwin', '/work/Repo', '/work/repo/Docs/A.md', 'Docs/A.md'],
    [
      'another case on Windows',
      'win32',
      win`C:\Work\Repo`,
      win`c:\work\repo\Docs\A.md`,
      win`Docs\A.md`,
    ],
    ['forward slashes on Windows', 'win32', win`C:\repo`, 'C:/repo/docs/a.md', win`docs\a.md`],
    ['two dots in a Windows name', 'win32', win`C:\repo`, win`C:\repo\..notes.md`, '..notes.md'],
    ['a Windows sibling prefix', 'win32', win`C:\repo`, win`C:\repo2\.env`, null],
    ['another Windows drive', 'win32', win`C:\repo`, win`D:\repo\.env`, null],
    ['a Windows drive root', 'win32', 'C:\\', win`C:\repo\a.md`, win`repo\a.md`],
  ])('%s (%s)', (_name, platform, root, candidate, expected) => {
    expect(relativeInside(root, candidate, platform)).toBe(expected);
    expect(isPathInside(root, candidate, platform)).toBe(expected !== null);
  });
});

describe('containment through links', () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'chord-containment-')));
  const root = join(temp, 'root');
  const outside = join(temp, 'outside');
  mkdirSync(join(root, 'real'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, 'real', 'a.md'), 'inside');
  writeFileSync(join(outside, 'secret.md'), 'outside');
  // 'junction' needs no privilege on Windows and is a plain symlink elsewhere.
  symlinkSync(outside, join(root, 'out'), 'junction');
  symlinkSync(join(root, 'real'), join(root, 'in'), 'junction');
  symlinkSync(join(outside, 'gone'), join(root, 'dangling'), 'junction');
  symlinkSync(root, join(temp, 'root-link'), 'junction');

  afterAll(() => removeDirSync(temp));

  it.each<[string, string, boolean]>([
    ['a real file', join('real', 'a.md'), true],
    ['a link that stays inside', join('in', 'a.md'), true],
    ['a link that leaves', join('out', 'secret.md'), false],
    ['a new file below a link that leaves', join('out', 'new', 'x.md'), false],
    ['a new file below real folders', join('real', 'new', 'x.md'), true],
    ['a path below a file', join('real', 'a.md', 'x.md'), true],
    ['a name no filesystem can hold, below a link that leaves', join('out', TOO_LONG), false],
    ['a link to nothing', 'dangling', false],
    ['a new file below a link to nothing', join('dangling', 'x.md'), false],
  ])('resolvesInside: %s', (_name, candidate, expected) => {
    expect(resolvesInside(root, join(root, candidate))).toBe(expected);
  });

  it('accepts a root that is itself reached through a link', () => {
    const linkedRoot = join(temp, 'root-link');
    expect(resolvesInside(linkedRoot, join(linkedRoot, 'real', 'new.md'))).toBe(true);
    expect(resolvesInside(linkedRoot, join(linkedRoot, 'out', 'secret.md'))).toBe(false);
  });

  it('takes a link that leads to itself as outside: nothing can be there', () => {
    symlinkSync(join(root, 'loop'), join(root, 'loop'), 'junction');
    expect(resolvesInside(root, join(root, 'loop', 'x.md'))).toBe(false);
  });

  // "Outside the project" would send the user looking for a link when the folder is only locked.
  it.runIf(CAN_DENY_FOLDER)('fails with the disk error on a folder it cannot read', () => {
    const locked = join(root, 'locked');
    mkdirSync(join(locked, 'docs'), { recursive: true });
    const restore = denyFolder(locked);
    try {
      expect(() => resolvesInside(root, join(locked, 'docs'))).toThrow(/EPERM|EACCES/);
    } finally {
      restore();
    }
  });

  it('isRealPathInside reports a missing file as ENOENT for the caller to map', () => {
    expect(isRealPathInside(root, join(root, 'in', 'a.md'))).toBe(true);
    expect(isRealPathInside(root, join(root, 'out', 'secret.md'))).toBe(false);
    expect(() => isRealPathInside(root, join(root, 'missing.md'))).toThrow(/ENOENT/);
  });
});
