import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createReleasedRepo,
  notesFile,
  RELEASE,
  releaseFiles,
  removeTempRepos,
} from './_testing/release-repo.ts';

/**
 * The decision about a release branch before it merges (`release-preflight.ts --trial`): the same
 * one release.yml makes after, on a merge commit no branch points at.
 */
afterEach(removeTempRepos);

const CLI = resolve(import.meta.dirname, '..', 'release-preflight.ts');
const HEALTH = `data:application/json,${encodeURIComponent('{"version":"v1.0.0"}')}`;

/** A released repo with `release/v1.1.0` unmerged, holding its notes and these commits. */
function releaseBranch(commits: [string, Record<string, string>][]) {
  const r = createReleasedRepo();
  r.git('checkout', '-q', '-b', 'release/v1.1.0');
  r.commit('docs(release): the notes (t-8)', notesFile('1.1.0'));
  for (const [subject, files] of commits) r.commit(subject, files);
  r.git('checkout', '-q', 'main');
  const trial = (branch = 'release/v1.1.0') => {
    const args = [CLI, '--trial', branch, '--onto', 'main', '--health-url', HEALTH];
    // As on a developer's machine: no repository name, no token, no outputs file.
    const { GITHUB_REPOSITORY: _r, GH_TOKEN: _t, GITHUB_OUTPUT: _o, ...env } = process.env;
    const run = spawnSync(process.execPath, args, { cwd: r.repo, encoding: 'utf8', env });
    return { code: run.status, out: `${run.stdout}${run.stderr}` };
  };
  return { ...r, trial };
}
const SECTION = '## v1.1.0 (2026-11-19)\n\n### Features\n\n- **renderer:** a (t-2)\n';
const VERSION_COMMIT: [string, Record<string, string>] = [
  RELEASE('v1.1.0'),
  {
    ...releaseFiles('1.1.0'),
    'CHANGELOG.md': `# Changelog\n\n${SECTION}\n## v1.0.0 (2026-11-18)\n`,
  },
];

describe('release-preflight.ts --trial', () => {
  it('accepts a branch with one release commit, and moves no branch', () => {
    const { git, trial } = releaseBranch([VERSION_COMMIT]);
    const refs = git('for-each-ref');

    const { code, out } = trial();

    expect(out).toContain('release v1.1.0');
    expect(code).toBe(0);
    expect(git('for-each-ref')).toBe(refs);
    expect(git('status', '--porcelain')).toBe('');
  });

  it('refuses a branch with two release commits', () => {
    const { trial } = releaseBranch([
      VERSION_COMMIT,
      [RELEASE('v1.1.0'), { 'CHANGELOG.md': `${VERSION_COMMIT[1]['CHANGELOG.md']}\n` }],
    ]);

    const { code, out } = trial();

    expect(out).toContain("2 commits 'chore(release): v1.1.0'");
    expect(code).toBe(1);
  });

  it('refuses a branch whose merge would publish nothing, saying why', () => {
    const { trial, tag } = releaseBranch([VERSION_COMMIT]);
    tag('v1.1.0');

    const { code, out } = trial();

    expect(out).toMatch(/publishes nothing: v1\.1\.0 is already tagged/);
    expect(code).toBe(1);
  });

  it('refuses a version main already names, whose release its own CI run decides', () => {
    const { git, commit, trial } = releaseBranch([VERSION_COMMIT]);
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'release/v1.1.0');
    git('checkout', '-q', '-b', 'release/again');
    commit('docs: more (t-9)', { 'docs/more.md': 'more\n' });

    const { code, out } = trial('release/again');

    expect(out).toContain('main already names v1.1.0');
    expect(code).toBe(1);
  });

  it('refuses a branch that conflicts with main, naming the file', () => {
    const { git, commit, trial } = releaseBranch([VERSION_COMMIT]);
    git('checkout', '-q', 'main');
    commit('docs: the changelog (t-7)', { 'CHANGELOG.md': '# Changelog\n\nchanged\n' });

    const { code, out } = trial();

    expect(out).toMatch(/does not merge[^]*CHANGELOG\.md/);
    expect(code).toBe(1);
  });
});
