import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSection } from './changelog.ts';
import {
  nextReleaseTag,
  parseReleaseTag,
  readReleaseCommits,
  readReleasePlan,
} from './release-plan.ts';

/**
 * The release plan (devstation-g98j, C3): which commits a release carries, the version they
 * add up to, and the tag grammar. The gate's notes phase reads it through release-plan.ts.
 */
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A repo whose commits carry `subjects` in turn; `tags` maps a subject's index to a release tag,
 * whose section lists every commit up to it.
 */
function createRepo(subjects: string[], tags: Record<number, string> = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'release-plan-'));
  temps.push(repo);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Release Plan Test');
  git('config', 'user.email', 'test@example.com');
  for (const [i, subject] of subjects.entries()) {
    writeFileSync(join(repo, `f${i}.txt`), `${i}\n`);
    if (tags[i]) {
      const section = buildSection(tags[i], '2026-10-31', subjects.slice(0, i + 1));
      writeFileSync(join(repo, 'CHANGELOG.md'), `# Changelog\n\n${section}`);
    }
    git('add', '-A');
    git('commit', '-q', '-m', subject);
    if (tags[i]) git('tag', '-a', tags[i], '-m', tags[i]);
  }
  return { repo, git };
}

describe('nextReleaseTag', () => {
  it('starts at v1.0.0', () => {
    expect(nextReleaseTag(null, ['fix(main): a (t-1)'])).toBe('v1.0.0');
  });

  it('bumps the minor for a feature and the patch otherwise', () => {
    expect(nextReleaseTag('v1.2.3', ['fix(main): a (t-1)', 'chore: b (t-2)'])).toBe('v1.2.4');
    expect(nextReleaseTag('v1.2.3', ['fix(main): a (t-1)', 'feat(renderer): b (t-2)'])).toBe(
      'v1.3.0'
    );
  });

  it('refuses a major bump, by bang or by footer', () => {
    expect(() => nextReleaseTag('v1.2.3', ['feat!: breaking (t-1)'])).toThrow(/major/);
    expect(() => nextReleaseTag('v1.2.3', ['feat: a (t-1)\n\nBREAKING CHANGE: gone'])).toThrow(
      /major/
    );
  });

  it('refuses an empty range', () => {
    expect(() => nextReleaseTag('v1.2.3', [])).toThrow(/no commits/);
  });
});

describe('parseReleaseTag', () => {
  it('accepts vX.Y.Z and vX.Y.Z-canary.N', () => {
    expect(parseReleaseTag('v1.0.0')).toEqual({ major: 1, minor: 0, patch: 0, canary: null });
    expect(parseReleaseTag('v2.10.3-canary.4')).toEqual({
      major: 2,
      minor: 10,
      patch: 3,
      canary: 4,
    });
  });

  it('refuses every other shape', () => {
    for (const tag of [
      'v1.0.0-rc1',
      '1.0.0',
      'v1.0',
      'v1.0.0-canary',
      'v1.0.0-beta.1',
      'v01.0.0',
    ]) {
      expect(() => parseReleaseTag(tag), tag).toThrow(/not a release tag/);
    }
  });
});

describe('readReleasePlan', () => {
  it('reads every commit since the last stable tag and the version they add up to', () => {
    const { repo } = createRepo(
      ['chore: one (t-1)', 'feat(main): two (t-2)', 'fix(main): three (t-3)'],
      { 0: 'v1.0.0' }
    );

    const plan = readReleasePlan(repo);

    expect(plan.from).toBe('v1.0.0');
    expect(plan.tag).toBe('v1.1.0');
    expect(plan.commits.map((c) => c.subject)).toEqual([
      'feat(main): two (t-2)',
      'fix(main): three (t-3)',
    ]);
  });

  it('takes the whole history before the first release', () => {
    const { repo } = createRepo(['chore: one (t-1)', 'fix(main): two (t-2)']);

    const plan = readReleasePlan(repo);

    expect(plan.from).toBeNull();
    expect(plan.tag).toBe('v1.0.0');
    expect(plan.commits).toHaveLength(2);
  });

  it('refuses a range holding a commit that breaks the commit rule, naming each one', () => {
    const { repo, git } = createRepo(['chore: one (t-1)', 'wip', 'fix: no bead']);
    const wip = git('rev-parse', '--short=12', 'HEAD~1');

    expect(() => readReleasePlan(repo)).toThrow(new RegExp(`${wip} wip[\\s\\S]*fix: no bead`));
  });
});

describe('a range holding what git revert wrote', () => {
  it('is planned, and undoing a feature is no feature: the patch goes up, not the minor', () => {
    const { repo, git } = createRepo(['chore: one (t-1)', 'feat(main): two (t-2)'], {
      1: 'v1.0.0',
    });
    git('revert', '--no-edit', 'HEAD');

    const plan = readReleasePlan(repo);

    expect(plan.tag).toBe('v1.0.1');
    expect(plan.commits.map((c) => c.subject)).toEqual(['Revert "feat(main): two (t-2)"']);
  });

  it('is refused when the title it undoes breaks the commit rule', () => {
    const { repo, git } = createRepo(['chore: one (t-1)', 'wip']);
    git('revert', '--no-edit', 'HEAD');

    expect(() => readReleasePlan(repo)).toThrow(
      /break the commit rule:[^]* wip\n[^]* Revert "wip"/
    );
  });
});

describe('a canary release', () => {
  it('before any release is v1.0.0-canary.1, over the whole history', () => {
    const { repo } = createRepo(['chore: one (t-1)', 'fix(main): two (t-2)']);

    const plan = readReleasePlan(repo, 'canary');

    expect(plan.from).toBeNull();
    expect(plan.tag).toBe('v1.0.0-canary.1');
    expect(plan.commits).toHaveLength(2);
  });

  it('starts at the last canary its branch holds and counts on from the highest there is', () => {
    const { repo, git } = createRepo(['chore: one (t-1)', 'fix(main): two (t-2)'], {
      0: 'v1.0.0',
      1: 'v1.0.1-canary.1',
    });
    // a canary of another branch takes its number, but its changes are not in this one
    git('checkout', '-q', '-b', 'side');
    git('commit', '-q', '--allow-empty', '-m', 'fix(main): elsewhere (t-9)');
    git('tag', '-a', 'v1.0.1-canary.3', '-m', 'v1.0.1-canary.3');
    git('checkout', '-q', 'main');
    writeFileSync(join(repo, 'later.txt'), 'later\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'fix(main): three (t-3)');

    const plan = readReleasePlan(repo, 'canary');

    expect(plan.tag).toBe('v1.0.1-canary.4');
    expect(plan.from).toBe('v1.0.1-canary.1');
    expect(plan.commits.map((c) => c.subject)).toEqual(['fix(main): three (t-3)']);
  });

  it('keeps the version of the canaries before it, whose feature is not in its own range', () => {
    const { repo } = createRepo(
      ['chore: one (t-1)', 'feat(main): two (t-2)', 'fix(main): three (t-3)'],
      { 0: 'v1.0.0', 1: 'v1.1.0-canary.1' }
    );

    expect(readReleasePlan(repo, 'canary')).toMatchObject({
      from: 'v1.1.0-canary.1',
      tag: 'v1.1.0-canary.2',
    });
  });

  it('starts at the stable release that followed the last canary', () => {
    const { repo } = createRepo(
      ['fix(main): one (t-1)', 'fix(main): two (t-2)', 'fix(main): three (t-3)'],
      { 0: 'v1.0.0-canary.10', 1: 'v1.0.0' }
    );

    expect(readReleasePlan(repo, 'canary')).toMatchObject({
      from: 'v1.0.0',
      tag: 'v1.0.1-canary.1',
    });
  });

  it('leaves a stable release its whole range, over the canaries since the last stable one', () => {
    const { repo } = createRepo(
      ['chore: one (t-1)', 'feat(main): two (t-2)', 'fix(main): three (t-3)'],
      { 0: 'v1.0.0', 1: 'v1.1.0-canary.1' }
    );

    const plan = readReleasePlan(repo);

    expect(plan).toMatchObject({ from: 'v1.0.0', tag: 'v1.1.0' });
    expect(plan.commits).toHaveLength(2);
  });

  it('is refused when nothing came after the last canary', () => {
    const { repo } = createRepo(['fix(main): one (t-1)'], { 0: 'v1.0.0-canary.1' });

    expect(() => readReleasePlan(repo, 'canary')).toThrow(/no commits since v1\.0\.0-canary\.1/);
  });

  it('after a stable release takes the next version, a feature bumping the minor', () => {
    const { repo } = createRepo(['chore: one (t-1)', 'feat(main): two (t-2)'], {
      0: 'v1.2.3',
    });

    expect(readReleasePlan(repo, 'canary').tag).toBe('v1.3.0-canary.1');
    expect(readReleasePlan(repo).tag).toBe('v1.3.0');
  });
});

describe('readReleaseCommits', () => {
  it("reads a merged PR's commits, parents before children, without the merge commit", () => {
    const { repo, git } = createRepo(['chore: seed (t-1)', 'fix(main): one (t-2)'], {
      0: 'v1.0.0',
    });
    git('checkout', '-q', '-b', 'topic');
    git('commit', '-q', '--allow-empty', '-m', 'feat(renderer): two (t-3)');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #1 from topic', 'topic');

    const { commits } = readReleaseCommits(repo, 'v1.1.0', 'HEAD');

    expect(commits.map((c) => c.subject)).toEqual([
      'fix(main): one (t-2)',
      'feat(renderer): two (t-3)',
    ]);
  });

  it('reads a ref that looks like an option as a revision, not as a git option', () => {
    const { repo } = createRepo(['chore: seed (t-1)']);
    const before = readdirSync(repo).sort();

    const ref = `--output=${join(repo, 'leak')}`;
    expect(() => readReleaseCommits(repo, 'v1.0.0', ref)).toThrow();
    expect(readdirSync(repo).sort()).toEqual(before);
  });
});

describe('release-plan.ts', () => {
  const cli = resolve(import.meta.dirname, '..', 'release-plan.ts');
  const run = (repo: string, args: string[], env: Record<string, string> = {}) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, CHORD_RELEASE_CHANNEL: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  it('prints the canary tag under CHORD_RELEASE_CHANNEL=canary or --channel canary', () => {
    const { repo } = createRepo(['fix(main): one (t-1)']);

    expect(JSON.parse(run(repo, ['--json'])).tag).toBe('v1.0.0');
    expect(JSON.parse(run(repo, ['--json'], { CHORD_RELEASE_CHANNEL: 'canary' })).tag).toBe(
      'v1.0.0-canary.1'
    );
    expect(JSON.parse(run(repo, ['--json', '--channel', 'canary'])).tag).toBe('v1.0.0-canary.1');
  });

  it('refuses a channel it does not know', () => {
    const { repo } = createRepo(['fix(main): one (t-1)']);

    expect(() => run(repo, ['--json', '--channel', 'beta'])).toThrow(/stable or canary/);
  });
});
