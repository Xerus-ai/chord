import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createReleasedRepo,
  NO_CI_ASKED,
  notesFile,
  pkg,
  RELEASE,
  removeTempRepos,
} from './lib/_testing/release-repo.ts';
import { readReleaseDecision } from './lib/release-preflight.ts';

/**
 * A PR that reaches main while a release PR is open is in the release's tag but not in its
 * CHANGELOG section, and the next release starts after that tag. These releases are cut with the
 * real scripts, as /release does.
 */
afterEach(removeTempRepos);

const HEALTH = `data:application/json,${encodeURIComponent('{"version":"v1.0.0"}')}`;

function repoWithReleases() {
  const r = createReleasedRepo();
  const script = (name: string, ...args: string[]) => {
    const run = spawnSync(process.execPath, [resolve(import.meta.dirname, name), ...args], {
      cwd: r.repo,
      encoding: 'utf8',
      env: { ...process.env, CHORD_RELEASE_CHANNEL: 'canary' },
    });
    return { code: run.status, out: `${run.stdout}${run.stderr}` };
  };
  const section = () => readFileSync(join(r.repo, 'CHANGELOG.md'), 'utf8').split(/^## /m)[1];
  const fix = (name: string) => r.commit(`fix(main): ${name} (t-7)`, { [`src/${name}.ts`]: '1\n' });
  /** Cuts release/v<version> from main: the notes, then the release commit with its section. */
  const cut = (version: string) => {
    r.git('checkout', '-q', '-B', `release/v${version}`, 'main');
    r.commit('docs(release): the notes (t-8)', notesFile(version));
    // The section is written on main, before the branch's own commits.
    r.git('checkout', '-q', '--detach', 'main');
    expect(script('changelog.ts', '--version', `v${version}`)).toMatchObject({ code: 0 });
    const text = readFileSync(join(r.repo, 'CHANGELOG.md'), 'utf8');
    r.git('checkout', '-q', '-f', `release/v${version}`);
    const files = { 'package.json': pkg(version), 'server/package.json': pkg(version) };
    r.commit(RELEASE(`v${version}`), { ...files, 'CHANGELOG.md': text });
    const written = section();
    r.git('checkout', '-q', 'main');
    return written;
  };
  const trial = (version: string) =>
    script(
      'release-preflight.ts',
      ...['--trial', `release/v${version}`, '--onto', 'main', '--health-url', HEALTH]
    );
  /** Merges release/v<version> as GitHub does, and decides and tags the merge as release.yml does. */
  const ship = async (version: string) => {
    const branch = `release/v${version}`;
    r.git('merge', '-q', '--no-ff', '-m', `Merge pull request from ${branch}`, branch);
    const head = r.git('rev-parse', 'HEAD');
    const decision = await readReleaseDecision(r.repo, head, async () => 'v1.0.0', NO_CI_ASKED);
    expect(decision).toMatchObject({ release: true, tag: `v${version}` });
    r.tag(`v${version}`, head);
  };
  return { ...r, script, fix, cut, trial, ship };
}

describe('a PR merged while the release PR is open', () => {
  it('before the trial: the trial names it, and the branch cut again tells it', () => {
    const { fix, cut, trial } = repoWithReleases();
    fix('early');
    cut('1.1.0-canary.1');
    fix('late');

    const refused = trial('1.1.0-canary.1');

    expect(refused.code).toBe(1);
    expect(refused.out).toContain('fix(main): late (t-7)');
    // Neither what the section tells nor the branch's own two commits is missing from it.
    expect(refused.out).not.toMatch(/early|the notes|chore\(release\): v/);

    expect(cut('1.1.0-canary.1')).toContain('late');
    expect(trial('1.1.0-canary.1')).toMatchObject({ code: 0 });
  });

  it('after the trial: the release goes out, and the next canary tells it, once', async () => {
    const { fix, cut, trial, ship, script } = repoWithReleases();
    fix('early');
    cut('1.1.0-canary.1');
    expect(trial('1.1.0-canary.1')).toMatchObject({ code: 0 });
    fix('late');
    await ship('1.1.0-canary.1');
    fix('next');

    const plan = JSON.parse(script('release-plan.ts', '--json').out);
    expect(plan).toMatchObject({ from: 'v1.1.0-canary.1', tag: 'v1.1.0-canary.2' });
    expect(plan.commits.map((c: { subject: string }) => c.subject)).toEqual([
      'fix(main): late (t-7)',
      'fix(main): next (t-7)',
    ]);
    const second = cut('1.1.0-canary.2');
    expect(second).toMatch(/late[^]*next/);
    expect(second).not.toContain('early');
    expect(trial('1.1.0-canary.2')).toMatchObject({ code: 0 });
    await ship('1.1.0-canary.2');

    fix('last');
    const third = cut('1.1.0-canary.3');
    expect(third).toContain('last');
    expect(third).not.toMatch(/early|late|next/);
  });

  it('alone since the last canary is nothing new to release', async () => {
    const { fix, cut, ship, script } = repoWithReleases();
    cut('1.1.0-canary.1');
    fix('late');
    await ship('1.1.0-canary.1');

    expect(script('release-plan.ts')).toMatchObject({
      code: 1,
      out: expect.stringContaining('no commits since v1.1.0-canary.1'),
    });
  });
});

describe('a commit git revert made', () => {
  const REVERT = 'Revert "fix(main): undone (t-7)"';

  it('is told beside the commit it undoes, and the release goes out', async () => {
    const { fix, git, cut, trial, ship } = repoWithReleases();
    fix('undone');
    git('revert', '--no-edit', 'HEAD');

    const written = cut('1.1.0-canary.1');

    expect(written).toContain('- **main:** undone (t-7)\n');
    expect(written).toContain(`- ${REVERT}\n`);
    expect(trial('1.1.0-canary.1')).toMatchObject({ code: 0 });
    await ship('1.1.0-canary.1');
  });

  it('merged after the section was written is named, though the commit it undoes is told', () => {
    const { fix, git, cut, trial } = repoWithReleases();
    fix('undone');
    cut('1.1.0-canary.1');
    git('revert', '--no-edit', 'HEAD');

    const refused = trial('1.1.0-canary.1');

    expect(refused.code).toBe(1);
    expect(refused.out).toContain('has no line for 1 commits');
    expect(refused.out).toContain(REVERT);
  });
});
