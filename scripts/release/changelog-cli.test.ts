import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSection } from './lib/changelog.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs a release script with node, as release.yml does, from `cwd`. */
function runScript(script: string, args: string[], cwd: string) {
  const r = spawnSync('node', ['--experimental-strip-types', join(HERE, script), ...args], {
    cwd,
    encoding: 'utf8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/**
 * A git repo with one commit per subject; `tags` maps a subject's index to a release tag, whose
 * section lists every commit up to it.
 */
function createRepo(subjects: string[], tags: Record<number, string> = {}): { repo: string } {
  const repo = mkdtempSync(join(tmpdir(), 'changelog-cli-'));
  temps.push(repo);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'changelog-test');
  git('config', 'user.email', 'changelog-test@chord.invalid');
  subjects.forEach((subject, i) => {
    writeFileSync(join(repo, `f${i}.txt`), subject);
    if (tags[i]) {
      const section = buildSection(tags[i], '2026-10-18', subjects.slice(0, i + 1));
      writeFileSync(join(repo, 'CHANGELOG.md'), `# Changelog\n\n${section}`);
    }
    git('add', '.');
    git('commit', '-q', '-m', subject);
    if (tags[i]) git('tag', '-a', tags[i], '-m', tags[i]);
  });
  return { repo };
}

describe('changelog.ts', () => {
  const SEEDED = ['chore: seed (devstation-ab12)', 'fix(main): a fix (devstation-cd34)'];

  it('writes what came after the last stable release into CHANGELOG.md, dated today by default', () => {
    const { repo } = createRepo(SEEDED, { 0: 'v1.0.0' });

    const r = runScript('changelog.ts', ['--version', 'v1.0.1'], repo);

    expect(r.code).toBe(0);
    const today = new Date().toISOString().slice(0, 10);
    expect(readFileSync(join(repo, 'CHANGELOG.md'), 'utf8')).toBe(
      `# Changelog\n\n## v1.0.1 (${today})\n\n### Fixes\n\n- **main:** a fix (devstation-cd34)\n` +
        '\n## v1.0.0 (2026-10-18)\n\n### Other\n\n- seed (devstation-ab12)\n'
    );
  });

  it('gives a canary only what came after the last one, and the stable release all of it', () => {
    const { repo } = createRepo([...SEEDED, 'fix(main): a later fix (devstation-ef56)'], {
      1: 'v1.0.0-canary.1',
    });
    const written = (version: string) => {
      expect(runScript('changelog.ts', ['--version', version], repo).code).toBe(0);
      return readFileSync(join(repo, 'CHANGELOG.md'), 'utf8').split(/^## /m)[1];
    };

    const canary = written('v1.0.0-canary.2');
    expect(canary).toContain('a later fix');
    expect(canary).not.toContain('a fix (devstation-cd34)');
    rmSync(join(repo, 'CHANGELOG.md'));
    // The first stable release: the whole history, the first commit included.
    expect(written('v1.0.0')).toMatch(/a fix[^]*a later fix[^]*seed/);
  });

  it('refuses a range with a subject that breaks the commit rule, and writes nothing', () => {
    const { repo } = createRepo(['chore: seed (devstation-ab12)', 'wip']);

    const r = runScript('changelog.ts', ['--version', 'v1.0.0'], repo);

    expect(r.code).not.toBe(0);
    expect(r.err).toContain('break the commit rule');
    expect(() => readFileSync(join(repo, 'CHANGELOG.md'))).toThrow();
  });

  it("extracts a version's section to --out release-notes/<tag>.md, making the directory", () => {
    const { repo } = createRepo(['feat(renderer): a feature (devstation-cd34)']);
    runScript('changelog.ts', ['--version', 'v1.0.0', '--date', '2026-10-19'], repo);

    const r = runScript(
      'changelog.ts',
      ['--extract', 'v1.0.0', '--out', 'release-notes/v1.0.0.md'],
      repo
    );

    expect(r.code).toBe(0);
    expect(readFileSync(join(repo, 'release-notes', 'v1.0.0.md'), 'utf8')).toBe(
      '### Features\n\n- **renderer:** a feature (devstation-cd34)\n'
    );
  });

  it('fails with its usage when arguments are missing', () => {
    const { repo } = createRepo(['chore: seed (devstation-ab12)']);
    for (const args of [[], ['--extract', 'v1.0.0']]) {
      const r = runScript('changelog.ts', args, repo);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain('Usage:');
    }
  });
});

describe('build.ts', () => {
  it('publishes, so it refuses to run without --release-notes', () => {
    const { repo } = createRepo(['chore: seed (devstation-ab12)']);

    const r = runScript('build.ts', ['--platform', 'win'], repo);

    expect(r.code).not.toBe(0);
    expect(r.err).toContain('--release-notes');
  });

  it('refuses a --release-notes file that does not exist before any build step runs', () => {
    const { repo } = createRepo(['chore: seed (devstation-ab12)']);

    const r = runScript(
      'build.ts',
      ['--platform', 'win', '--arch', 'x64', '--release-notes', 'release-notes/v1.0.0.md'],
      repo
    );

    expect(r.code).not.toBe(0);
    expect(r.err).toContain(
      `release notes file not found: ${join(repo, 'release-notes', 'v1.0.0.md')}`
    );
    expect(r.out).not.toContain('Building');
  });
});
