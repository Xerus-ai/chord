import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { shortNameOf } from '../src/main/core/utils/_testing/short-name-of';
import { decide, judge } from './mutation/run.mjs';

/**
 * devstation-2dgv.115: `pnpm run test:mutation --changed <base> --break <score>` is gate verify's
 * check that the tests of a change test it. It passes the changed lines of non-test source under
 * src/ and server/src (git diff -U0 against the base, plus new files) to Stryker as
 * `--mutate file:a-b` ranges, prints every surviving mutant and exits 1 when the score on those
 * lines is below --break. These run the script as gate verify does, a node process in a git repo;
 * the break cases run real Stryker on a toy project through the app's own stryker.config.mjs.
 */
const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const APP = join(SCRIPTS, '..');
const RUN = join(SCRIPTS, 'mutation', 'run.mjs');
const dirs: string[] = [];
const links: string[] = [];
afterAll(() => {
  // The link to the app's packages goes first, by itself, so removing a toy never reaches them.
  for (const l of links) unlinkSync(l);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'core.autocrlf=false', ...args],
    { cwd, encoding: 'utf8' }
  );
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const repo = (files: Record<string, string>) => {
  // Vite resolves imports to real paths: under a Windows short name (`RUNNER~1`) no test would be
  // related to the mutated file.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mutation-run-')));
  dirs.push(dir);
  put(dir, files);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
};
const put = (dir: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
};
const run = (cwd: string, ...args: string[]) =>
  spawnSync('node', [RUN, ...args], { cwd, encoding: 'utf8', timeout: 400_000 });
const lines = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => `export const v${from + i} = ${from + i};`).join('\n') + '\n';

describe('test:mutation ranges (2dgv.115)', () => {
  it('passes the changed lines of non-test source under src/ and server/src as file:a-b ranges', () => {
    const dir = repo({
      'src/a.ts': lines(12),
      'src/a.test.ts': lines(3),
      'server/src/b.ts': lines(4),
      'docs/readme.md': 'one\n',
    });
    // a.ts: lines 3-4 replaced, line 10 replaced; b.ts: a line added at the end; c.ts new (3 lines).
    const a = lines(12).split('\n');
    a[2] = 'export const v3 = 30;';
    a[3] = 'export const v4 = 40;';
    a[9] = 'export const v10 = 100;';
    put(dir, {
      'src/a.ts': a.join('\n'),
      'src/a.test.ts': lines(4),
      'server/src/b.ts': lines(5),
      'src/renderer/c.ts': lines(3),
      'src/main/_testing/fixture.ts': lines(2),
      'docs/readme.md': 'two\n',
    });
    const r = run(dir, '--changed', 'HEAD', '--break', '50', '--list');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout.trim().split(/\r?\n/).sort()).toEqual(
      ['server/src/b.ts:5-5', 'src/a.ts:3-4', 'src/a.ts:10-10', 'src/renderer/c.ts:1-3'].sort()
    );
  });

  // The base (origin/main) moves on after the branch: its new commits are not the change.
  it('measures the change from its fork point, not from where the base has moved since', () => {
    const dir = repo({ 'src/a.ts': lines(6) });
    git(dir, 'checkout', '-q', '-b', 'upstream');
    const up = lines(6).split('\n');
    up[0] = 'export const v1 = 10;';
    put(dir, { 'src/a.ts': up.join('\n') });
    git(dir, 'commit', '-q', '-am', 'upstream moves on');
    git(dir, 'checkout', '-q', 'main');
    const mine = lines(6).split('\n');
    mine[4] = 'export const v5 = 50;';
    put(dir, { 'src/a.ts': mine.join('\n') });
    const r = run(dir, '--changed', 'upstream', '--break', '50', '--list');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout.trim().split(/\r?\n/)).toEqual(['src/a.ts:5-5']);
  });

  // A user git config may rename the diff prefixes ('+++ w/...'): the ranges are still found.
  it('finds the changed lines whatever prefixes the user config gives the diff', () => {
    const dir = repo({ 'src/a.ts': lines(3) });
    git(dir, 'config', 'diff.mnemonicPrefix', 'true');
    const a = lines(3).split('\n');
    a[1] = 'export const v2 = 20;';
    put(dir, { 'src/a.ts': a.join('\n') });
    const r = run(dir, '--changed', 'HEAD', '--break', '50', '--list');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout.trim().split(/\r?\n/)).toEqual(['src/a.ts:2-2']);
  });

  // Wrapping a block moves all of it to the right: only what was edited in it needs a test.
  it('leaves out lines that were only indented, and keeps the one edited among them', () => {
    const dir = repo({ 'src/a.ts': lines(5) });
    const moved = lines(5).replace(/^(?=.)/gm, '  ');
    put(dir, { 'src/a.ts': moved });
    const none = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(none.status, none.stdout + none.stderr).toBe(0);
    expect(none.stdout).toContain('nothing to mutate');
    put(dir, { 'src/a.ts': moved.replace('v3 = 3', 'v3 = 30') });
    const r = run(dir, '--changed', 'HEAD', '--break', '50', '--list');
    expect(r.stdout.trim().split(/\r?\n/)).toEqual(['src/a.ts:3-3']);
  });

  it('exits 0 with nothing to mutate when no source line changed, without running Stryker', () => {
    const dir = repo({ 'src/a.ts': lines(2), 'src/a.test.ts': lines(2) });
    put(dir, { 'src/a.test.ts': lines(3) });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('nothing to mutate');
    expect(r.stdout).not.toMatch(/score/);
  });

  it('refuses to run without a break', () => {
    const dir = repo({ 'src/a.ts': lines(2) });
    const r = run(dir, '--changed', 'HEAD');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--break');
  });

  // PR #53 review: a mutant whose runner failed is no verdict on the tests. It is reported and
  // left out of the score, never silently dropped.
  it('reports a mutant that ended in a runtime error and leaves it out of the score', () => {
    const at = (line: number, status: string, mutatorName: string) => ({
      status,
      mutatorName,
      replacement: 'x',
      location: { start: { line } },
    });
    const report = {
      files: { 'src/a.ts': { mutants: [at(2, 'Killed', 'A'), at(2, 'RuntimeError', 'B')] } },
    };
    const j = judge(report, ['src/a.ts:1-3']);
    expect(j).toMatchObject({ killed: 1, total: 1, survivors: [] });
    expect(j.errors).toEqual(['error src/a.ts:2 B: x']);
  });

  // PR #55 review: a runtime error on the changed lines fails the run (exit 2), naming it.
  it('fails the run with exit 2 when a mutant on the changed lines ended in a runtime error', () => {
    const judged = {
      killed: 3,
      total: 3,
      survivors: [],
      errors: ['error src/a.ts:2 B: x'],
      unmeasured: [],
    };
    const { code, lines: out } = decide(judged, 50);
    expect(code).toBe(2);
    expect(out[0]).toBe('error src/a.ts:2 B: x');
    expect(out.at(-1)).toContain('1 mutants on the changed lines ended in a runtime error');
    expect(decide({ ...judged, errors: [] }, 50).code).toBe(0);
  });

  // The runner breaking down says nothing about the tests: counted as caught, a machine short of
  // memory would pass any change. Only a test file that could not load is the defect's doing.
  it.each([
    ['a dead worker', 'An error occurred outside of a test run: Error: Worker exited unexpectedly'],
    ['a failed runner', 'Test runner crashed. Tried twice to restart it without any luck.'],
  ])('does not count %s as caught', (_name, statusReason) => {
    const mutant = { status: 'RuntimeError', statusReason, mutatorName: 'A', replacement: 'x' };
    const report = {
      files: { 'src/a.ts': { mutants: [{ ...mutant, location: { start: { line: 2 } } }] } },
    };
    const judged = judge(report, ['src/a.ts:1-3']);
    expect(judged.killed).toBe(0);
    expect(decide(judged, 50).code).toBe(2);
  });

  // PR #55 review: a mutant outside this run's ranges is not this change's: it takes no part.
  it('leaves a mutant outside the ranges out of the score', () => {
    const at = (line: number, status: string) => ({
      status,
      mutatorName: 'A',
      replacement: 'x',
      location: { start: { line } },
    });
    const report = {
      files: {
        'src/a.ts': { mutants: [at(2, 'Survived'), at(9, 'Killed')] },
        'src/b.ts': { mutants: [at(2, 'Killed')] },
      },
    };
    expect(judge(report, ['src/a.ts:1-3'])).toMatchObject({
      killed: 0,
      total: 1,
      survivors: ['survived src/a.ts:2 A: x'],
    });
  });
});

// A toy project linked to the app's packages, mutated through the app's stryker.config.mjs. The
// change adds isSmall; the weak test calls it and asserts nothing, the strong one asserts the
// boundary every Stryker mutant of `x <= 3` moves.
describe('test:mutation break (2dgv.115)', () => {
  const CLAMP =
    'export function clamp(x: number, low: number, high: number): number {\n  if (x < low) return low;\n  if (x > high) return high;\n  return x;\n}\n';
  const IS_SMALL = '\nexport function isSmall(x: number): boolean {\n  return x <= 3;\n}\n';
  const WEAK =
    "import { expect, it } from 'vitest';\nimport { isSmall } from './calc';\n\nit('runs', () => {\n  isSmall(2);\n  expect(true).toBe(true);\n});\n";
  const STRONG =
    "import { expect, it } from 'vitest';\nimport { isSmall } from './calc';\n\nit('draws the line at 3', () => {\n  expect(isSmall(3)).toBe(true);\n  expect(isSmall(4)).toBe(false);\n});\n";
  const VIA_HELPER =
    "import { it } from 'vitest';\nimport { check } from '../test-support/check';\nimport { isSmall } from './calc';\n\nit('draws the line at 3', () => {\n  check(isSmall);\n});\n";
  const WEAK_CHECK = 'export function check(f: (x: number) => boolean): void {\n  f(2);\n}\n';
  const STRONG_CHECK =
    "import { expect } from 'vitest';\n\nexport function check(f: (x: number) => boolean): void {\n  expect(f(3)).toBe(true);\n  expect(f(4)).toBe(false);\n}\n";
  const toy = (test: string) => {
    const dir = repo({
      'package.json': '{ "name": "toy", "private": true, "type": "module" }\n',
      'vitest.config.ts':
        "import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: { include: ['src/**/*.test.ts'] } });\n",
      '.gitignore': 'node_modules\nreports/\n.stryker-tmp/\n',
      'src/calc.ts': CLAMP,
      'src/calc.test.ts': test,
    });
    copyFileSync(join(APP, 'stryker.config.mjs'), join(dir, 'stryker.config.mjs'));
    copyFileSync(join(APP, 'vitest.mutation.config.ts'), join(dir, 'vitest.mutation.config.ts'));
    symlinkSync(join(APP, 'node_modules'), join(dir, 'node_modules'), 'junction');
    links.push(join(dir, 'node_modules'));
    put(dir, { 'src/calc.ts': CLAMP + IS_SMALL });
    return dir;
  };

  it('exits 1 below the break and prints every survivor of the changed lines', () => {
    const r = run(toy(WEAK), '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(/^mutation: score 0% \(0 of \d+ killed\), break 50%$/m);
    expect(r.stdout).toMatch(/^survived src\/calc\.ts:8 /m);
    // clamp did not change: no mutant of lines 1-5.
    expect(r.stdout).not.toMatch(/^survived src\/calc\.ts:[1-5] /m);
  }, 420_000);

  it('exits 0 when the tests kill the mutants of the changed lines', () => {
    const r = run(toy(STRONG), '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^mutation: score 100% \((\d+) of \1 killed\), break 50%$/m);
    expect(r.stdout).not.toMatch(/^survived/m);
  }, 420_000);

  // As zod does with a discriminated union whose option lost its key: the module throws while it
  // loads, before any test of it can start.
  const TABLE =
    "const OPTIONS = [{ kind: 'a' }, { kind: 'b' }];\nfor (const option of OPTIONS) if (!option.kind) throw new Error('an option without a kind');\nexport const kinds = OPTIONS.map((option) => option.kind).join();\n";
  const TABLE_TEST =
    "import { expect, it } from 'vitest';\nimport { kinds } from './table';\n\nit('lists the kinds', () => {\n  expect(kinds).toBe('a,b');\n});\n";

  it('counts a mutant that stops its module from loading as killed, and names it', () => {
    const dir = toy(STRONG);
    put(dir, { 'src/calc.ts': CLAMP, 'src/table.ts': TABLE, 'src/table.test.ts': TABLE_TEST });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^killed \(a test file could not load\) src\/table\.ts:1 /m);
  }, 420_000);

  it('exits 2 for a suite that cannot load without any mutant', () => {
    const dir = toy(STRONG);
    put(dir, {
      'src/calc.ts': CLAMP,
      'src/table.ts': TABLE.replace("'b'", "''"),
      'src/table.test.ts': TABLE_TEST,
    });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(2);
    expect(r.stdout).not.toMatch(/score/);
  }, 420_000);

  // GitHub's Windows machines keep their temp folder under C:\\Users\\RUNNER~1. Stryker names a file
  // as its folder is spelled and vitest by its long path: tests that do kill would score 0.
  it.runIf(process.platform === 'win32')(
    'finds the tests of a folder opened by its short name',
    () => {
      const short = shortNameOf(toy(STRONG));
      expect(short).toContain('~');
      const r = run(short, '--changed', 'HEAD', '--break', '50');
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toMatch(/^mutation: score 100% /m);
    },
    420_000
  );

  // PR #53 review: a second run in one repo must score this run's lines only. isSmall lands, then
  // only clamp changes, which the strong test never calls: its mutants survive and nothing of
  // the first run's kills may count.
  it('scores only the lines this run changed, on a second run in one repo', () => {
    const dir = toy(STRONG);
    expect(run(dir, '--changed', 'HEAD', '--break', '50').status).toBe(0);
    git(dir, 'commit', '-q', '-am', 'isSmall lands');
    put(dir, {
      'src/calc.ts': (CLAMP + IS_SMALL).replace(
        'if (x < low) return low;',
        'if (x <= low) return low;'
      ),
    });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(/^mutation: score 0% \(0 of \d+ killed\), break 50%$/m);
    expect(r.stdout).not.toMatch(/^survived( \(no coverage\))? src\/calc\.ts:8 /m);
  }, 840_000);

  // PR #53 review: a test helper strengthened between two runs is seen on the second.
  it('sees a test helper edited between two runs in one repo', () => {
    const dir = toy(VIA_HELPER);
    put(dir, { 'test-support/check.ts': WEAK_CHECK });
    expect(run(dir, '--changed', 'HEAD', '--break', '50').status).toBe(1);
    put(dir, { 'test-support/check.ts': STRONG_CHECK });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^mutation: score 100% \((\d+) of \1 killed\), break 50%$/m);
  }, 840_000);

  // PR #53 review: Stryker's runners share the machine's ports. A global setup that holds one
  // fixed port, as the app's browser stand-in does, must not collide between runners.
  it('runs the tests of one mutant at a time, so a fixed-port global setup never collides', () => {
    const port = 40_000 + Math.floor(Math.random() * 20_000);
    const dir = toy(STRONG);
    put(dir, {
      'vitest.config.ts':
        "import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: { include: ['src/**/*.test.ts'], globalSetup: ['global-setup.ts'] } });\n",
      'global-setup.ts': `import { createServer } from 'node:net';\n\nexport default async function () {\n  const server = createServer();\n  await new Promise<void>((resolve, reject) => {\n    server.once('error', reject);\n    server.listen(${port}, '127.0.0.1', () => resolve());\n  });\n  return () => new Promise<void>((resolve) => server.close(() => resolve()));\n}\n`,
    });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^mutation: score 100% \((\d+) of \1 killed\), break 50%$/m);
    expect(r.stdout).not.toMatch(/^error /m);
  }, 840_000);

  // devstation-tv8n: a suite that points HOME at its own folder sees it in os.homedir(), as in the
  // test run. In a worker thread process.env is a copy, and the suites that guard the user's real
  // home refuse to run.
  it('runs suites in a process, so a changed HOME reaches os.homedir()', () => {
    const dir = toy(STRONG);
    put(dir, {
      'src/home.test.ts':
        "import { homedir } from 'node:os';\nimport { expect, it } from 'vitest';\nimport { isSmall } from './calc';\n\nit('reads the home a suite set', () => {\n  process.env.HOME = process.env.USERPROFILE = import.meta.dirname;\n  expect(homedir()).toBe(import.meta.dirname);\n  expect(isSmall(1)).toBe(true);\n});\n",
    });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(0);
  }, 420_000);

  // PR #53 review: a change no test reaches is untested code, not a crash: its mutants are listed
  // as not covered and the score is 0.
  it('lists the mutants of a change no test reaches as not covered', () => {
    const dir = toy(STRONG);
    put(dir, {
      'src/calc.ts': CLAMP,
      'src/lonely.ts': 'export function lonely(x: number): boolean {\n  return x > 1;\n}\n',
    });
    const r = run(dir, '--changed', 'HEAD', '--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(/^survived \(no coverage\) src\/lonely\.ts:2 /m);
    expect(r.stdout).toMatch(/^mutation: score 0% \(0 of \d+ killed\), break 50%$/m);
  }, 840_000);
});

// The app's mutation config runs every vitest project the mutation job can: a project added to or
// dropped from vitest.config.ts, or node-codex / deploy-db let back in, fails here (2dgv.132).
describe('test:mutation vitest config (2dgv.132)', () => {
  it('runs every project but node-codex and deploy-db', async () => {
    const { default: config } = await import('../vitest.mutation.config');
    const names = (config.test?.projects ?? []).map(
      (p) => (p as { test?: { name?: string } }).test?.name
    );
    expect([...names].sort()).toEqual(['browser', 'node', 'node-lane-runs', 'node-solo', 'server']);
  });
});
