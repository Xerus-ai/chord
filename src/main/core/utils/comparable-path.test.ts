import { describe, expect, it } from 'vitest';
import { comparablePath } from './comparable-path';

describe('comparablePath', () => {
  it.each<[NodeJS.Platform, string, string, boolean]>([
    ['darwin', '/Users/ana/Repo', '/users/ana/repo/', true],
    ['win32', String.raw`C:\Repo`, 'c:/repo', true],
    ['linux', '/home/ana/Repo', '/home/ana/repo', false],
  ])('on %s, %s and %s are one folder: %s', (platform, left, right, same) => {
    expect(comparablePath(left, platform) === comparablePath(right, platform)).toBe(same);
  });
});
