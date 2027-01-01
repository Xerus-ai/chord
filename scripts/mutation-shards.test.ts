import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * devstation-zb8y.1: CI splits the mutants of a large change over parallel jobs. `--plan` prints
 * the shards, `--shard k` runs shard k's own mutants and writes shard-<k>.json, `--join <dir>`
 * judges the score over all of them. No mutant may be lost or counted twice, and a shard that gave
 * no usable report fails the check: a green check over half the mutants is the bug these catch.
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

const put = (dir: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
};
const repo = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'mutation-shards-'));
  dirs.push(dir);
  put(dir, files);
  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['add', '.'],
    ['commit', '-q', '-m', 'base'],
  ]) {
    const id = ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'core.autocrlf=false'];
    const r = spawnSync('git', [...id, ...args], { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  }
  return dir;
};
const run = (cwd: string, ...args: string[]) =>
  spawnSync('node', [RUN, '--changed', 'HEAD', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 400_000,
  });
/** Lines that hold no mutant: they make a change large without making its test slow. */
const filler = (n: number) => '// filler\n'.repeat(n);

describe('test:mutation --plan (zb8y.1)', () => {
  const plan = (changedLines: number) => {
    const dir = repo({ 'src/a.ts': 'export {};\n' });
    put(dir, { 'src/new.ts': filler(changedLines) });
    const r = run(dir, '--plan');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    return JSON.parse(r.stdout) as number[];
  };

  it('runs a small change in one shard', () => {
    expect(plan(30)).toEqual([1]);
  });

  // PR #58: 1,817 changed lines, 1,276 mutants, about 145 minutes one after another. 15 minutes a
  // job, about 4 of them setup and the first test run, needs 13 shards or more.
  it('splits a change the size of PR #58 far enough to end within 15 minutes', () => {
    const shards = plan(1817);
    expect(shards.length).toBeGreaterThanOrEqual(13);
    expect(shards).toEqual(shards.map((_, i) => i + 1));
  });

  // Shards CI cannot run at once wait for a runner and then repeat setup and the first test run.
  it('never plans more shards than CI runs at once', () => {
    expect(plan(2_001)).toHaveLength(20);
    expect(plan(200_000)).toHaveLength(20);
    const ci = parse(readFileSync(join(APP, '.github', 'workflows', 'ci.yml'), 'utf8'));
    expect(ci.jobs['mutation-shard'].strategy['max-parallel']).toBeGreaterThanOrEqual(20);
  });

  it('plans one shard for a change without source lines, which then passes', () => {
    const dir = repo({ 'src/a.ts': 'export {};\n' });
    put(dir, { 'docs/readme.md': 'two\n' });
    expect(JSON.parse(run(dir, '--plan').stdout)).toEqual([1]);
    const shard = run(dir, '--shard', '1');
    expect(shard.status, shard.stdout + shard.stderr).toBe(0);
    // The job uploads this file, and an upload that finds nothing fails it.
    expect(existsSync(join(dir, 'reports/mutation/shard-1.json'))).toBe(true);
    const joined = run(dir, '--break', '50', '--join', 'reports/mutation');
    expect(joined.status, joined.stdout + joined.stderr).toBe(0);
  });
});

// A toy project linked to the app's packages, mutated through the app's stryker.config.mjs. The
// change is long enough for two shards; isSmall is tested, isBig runs with nothing asserted.
describe('test:mutation --shard and --join with Stryker (zb8y.1)', () => {
  const CALC =
    'export function isSmall(x: number): boolean {\n  return x <= 3;\n}\n\nexport function isBig(x: number): boolean {\n  return x > 9;\n}\n';
  // Appends the mutant each test run has active: which mutants really ran, and how often.
  const TEST = `import { appendFileSync } from 'node:fs';
import { afterAll, expect, it } from 'vitest';
import { isBig, isSmall } from './calc';

afterAll(() => {
  const active = (globalThis as { __stryker__?: { activeMutant?: string } }).__stryker__?.activeMutant;
  if (active !== undefined) appendFileSync(process.env.RAN as string, active + '\\n');
});
it('draws the line at 3', () => {
  isBig(1);
  expect(isSmall(3)).toBe(true);
  expect(isSmall(4)).toBe(false);
});
`;
  const toy = (test: string, change: Record<string, string>) => {
    const dir = repo({
      'package.json': '{ "name": "toy", "private": true, "type": "module" }\n',
      'vitest.config.ts':
        "import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: { include: ['src/**/*.test.ts'] } });\n",
      '.gitignore': 'node_modules\nreports/\n.stryker-tmp/\nran-*\n',
      'src/calc.ts': 'export {};\n',
      'src/calc.test.ts': test,
    });
    for (const f of ['stryker.config.mjs', 'vitest.mutation.config.ts'])
      copyFileSync(join(APP, f), join(dir, f));
    symlinkSync(join(APP, 'node_modules'), join(dir, 'node_modules'), 'junction');
    links.push(join(dir, 'node_modules'));
    put(dir, change);
    return dir;
  };
  const ranIn = (dir: string, name: string, ...args: string[]) => {
    const file = join(dir, `ran-${name}`);
    writeFileSync(file, '');
    process.env.RAN = file;
    const r = run(dir, ...args);
    delete process.env.RAN;
    return { ...r, ran: readFileSync(file, 'utf8').split('\n').filter(Boolean).sort() };
  };
  const verdict = (out: string) =>
    out.split(/\r?\n/).filter((l) => /^(survived|mutation: score)/.test(l));

  describe('a change of two shards', () => {
    let whole: ReturnType<typeof ranIn>;
    let shards: ReturnType<typeof ranIn>[];
    let joined: ReturnType<typeof run>;
    beforeAll(() => {
      const dir = toy(TEST, { 'src/calc.ts': CALC + filler(120) });
      expect(JSON.parse(run(dir, '--plan').stdout)).toEqual([1, 2]);
      whole = ranIn(dir, 'whole', '--break', '50');
      shards = [1, 2].map((k) => ranIn(dir, `shard-${k}`, '--shard', String(k)));
      joined = run(dir, '--break', '50', '--join', 'reports/mutation');
    }, 840_000);

    it('runs every mutant in exactly one shard', () => {
      for (const s of shards) {
        expect(s.status, s.stdout + s.stderr).toBe(0);
        expect(s.ran.length).toBeGreaterThan(0);
      }
      expect(whole.ran.length).toBeGreaterThan(4);
      expect(shards.flatMap((s) => s.ran).sort()).toEqual(whole.ran);
    });

    it('joins to the score and the survivors of the run without shards', () => {
      expect(verdict(whole.stdout).length).toBeGreaterThan(1);
      expect(verdict(joined.stdout)).toEqual(verdict(whole.stdout));
      expect(joined.status, joined.stdout + joined.stderr).toBe(whole.status);
    });
  });

  // Untested code must not pass because each shard found no test to run.
  it('scores a change no test reaches 0 over its shards', () => {
    const dir = toy("import { it } from 'vitest';\n\nit('runs', () => {});\n", {
      'src/lonely.ts': `export function lonely(x: number): boolean {\n  return x > 1;\n}\n${filler(120)}`,
    });
    for (const k of ['1', '2']) {
      const s = run(dir, '--shard', k);
      expect(s.status, s.stdout + s.stderr).toBe(0);
    }
    const r = run(dir, '--break', '50', '--join', 'reports/mutation');
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(/^survived \(no coverage\) src\/lonely\.ts:2 /m);
    expect(r.stdout).toMatch(/^mutation: score 0% \(0 of [1-9]\d* killed\), break 50%$/m);
  }, 840_000);
});

// The reports of a two-shard change, written by hand: four mutants, shard 1 owns ids 0 and 2,
// shard 2 owns 1 and 3.
describe('test:mutation --join (zb8y.1)', () => {
  type Shard = {
    shard: number;
    of: number;
    ranges: string[];
    report: { files: Record<string, { mutants: Record<string, unknown>[] }> };
  };
  const RANGES = ['src/a.ts:1-150'];
  const record = (shard: number, statuses: string[]): Shard => ({
    shard,
    of: 2,
    ranges: RANGES,
    report: {
      files: {
        'src/a.ts': {
          mutants: statuses.map((status, i) => ({
            id: String(i),
            status,
            mutatorName: `M${i}`,
            replacement: 'x',
            location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 9 } },
          })),
        },
      },
    },
  });
  const one = (a = 'Killed', b = 'Killed') => record(1, [a, 'Pending', b, 'Pending']);
  const two = (a = 'Killed', b = 'Killed') => record(2, ['Pending', a, 'Pending', b]);
  const join2 = (shards: Shard[], at = '50') => {
    const dir = repo({ 'docs/readme.md': 'one\n' });
    put(dir, { 'src/a.ts': filler(150) });
    mkdirSync(join(dir, 'in'));
    for (const s of shards)
      writeFileSync(join(dir, 'in', `shard-${s.shard}.json`), JSON.stringify(s));
    return run(dir, '--break', at, '--join', 'in');
  };

  it('counts the mutants of every shard', () => {
    const r = join2([one('Killed', 'Survived'), two('Killed', 'Timeout')], '75');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^mutation: score 75% \(3 of 4 killed\), break 75%$/m);
    expect(r.stdout).toMatch(/^survived src\/a\.ts:3 M2: x$/m);
  });

  it('fails below the break for survivors that are all in one shard', () => {
    const r = join2([one(), two('Survived', 'NoCoverage')], '75');
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(/^mutation: score 50% \(2 of 4 killed\), break 75%$/m);
  });

  it('fails for a runtime error in any shard, as the run without shards does', () => {
    const r = join2([one(), two('RuntimeError', 'Killed')]);
    expect(r.status, r.stdout + r.stderr).toBe(2);
    expect(r.stderr).toContain('error src/a.ts:2 M1: x');
  });

  const changed = (s: Shard, edit: (s: Shard) => void) => {
    edit(s);
    return s;
  };
  it.each<[string, Shard[], string]>([
    ['a shard without a report', [one()], 'shard 2'],
    ['no report at all', [], 'shard 1'],
    ['a report of another split', [one(), changed(two(), (s) => (s.of = 3))], 'shard 2'],
    [
      'a report of another change',
      [one(), changed(two(), (s) => (s.ranges = ['src/a.ts:1-149']))],
      'shard 2',
    ],
    ['an own mutant that was not run', [one(), two('Killed', 'Pending')], 'shard 2'],
    [
      'a report that lacks a mutant',
      [one(), changed(two(), (s) => s.report.files['src/a.ts'].mutants.pop())],
      'shard 2',
    ],
    [
      'a report that numbers the mutants differently',
      [one(), changed(two(), (s) => (s.report.files['src/a.ts'].mutants[1].mutatorName = 'M9'))],
      'shard 2',
    ],
  ])('exits 2 for %s, naming the shard', (_, shards, named) => {
    const r = join2(shards);
    expect(r.status, r.stdout + r.stderr).toBe(2);
    expect(r.stderr).toContain(named);
    expect(r.stdout).not.toMatch(/score/);
  });
});

// The workflow around it: what GitHub shows as "mutation (Linux)" is the judge, and it fails for
// any shard job that did not succeed, even one whose earlier attempt left a report behind.
describe('the mutation jobs of ci.yml (zb8y.1)', () => {
  type Step = {
    name?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  };
  type Job = {
    name: string;
    if?: string;
    needs?: string[];
    steps: Step[];
    strategy?: { 'fail-fast': boolean; matrix: { shard: string } };
  };
  const { jobs } = parse(readFileSync(join(APP, '.github', 'workflows', 'ci.yml'), 'utf8')) as {
    jobs: Record<string, Job>;
  };
  const uses = (job: Job, action: string) =>
    job.steps.find((s) => s.uses?.startsWith(`actions/${action}@`))?.with ?? {};

  it('judges after the shards, whatever they ended as, and fails unless all succeeded', () => {
    const judge = jobs.mutation;
    expect(judge.name).toBe('mutation (Linux)');
    expect(judge.needs).toContain('mutation-shard');
    // Without always() GitHub skips the job when a shard failed or the run was cancelled, and
    // auto-merge reads a skipped check as passed.
    expect(judge.if).toBe("github.event_name == 'pull_request' && always()");
    const step = judge.steps[0];
    expect(step.env).toEqual({ SHARDS: '${{ needs.mutation-shard.result }}' });
    const exit = (SHARDS: string) =>
      spawnSync('bash', ['-e', '-c', step.run as string], { env: { ...process.env, SHARDS } })
        .status;
    expect(exit('success')).toBe(0);
    for (const result of ['failure', 'cancelled', 'skipped', ''])
      expect(exit(result), result).not.toBe(0);
  });

  it('runs every planned shard to its end and hands each report to the judge', () => {
    const shard = jobs['mutation-shard'];
    expect(shard.strategy?.['fail-fast']).toBe(false);
    expect(shard.strategy?.matrix.shard).toBe(
      '${{ fromJSON(needs.mutation-plan.outputs.shards) }}'
    );
    const up = uses(shard, 'upload-artifact');
    expect(up).toMatchObject({ 'if-no-files-found': 'error', overwrite: true });
    const down = uses(jobs.mutation, 'download-artifact');
    expect(down['merge-multiple']).toBe(true);
    const name = String(up.name).replace('${{ matrix.shard }}', '7');
    expect(name).toMatch(new RegExp(`^${String(down.pattern).replace('*', '\\d+')}$`));
    const judged = jobs.mutation.steps.map((s) => s.run ?? '').join('\n');
    expect(judged).toContain(`--join ${String(down.path)}`);
  });
});

// devstation-2dgv.180: GitHub checks a pull request out merged into today's main, while the event's
// base.sha stays main as it was when the pull request was opened. Measured from there, PR 62, one
// text file, planned 71 shards for what others had merged since.
describe('the base of the mutation jobs of ci.yml (2dgv.180)', () => {
  type Job = { steps: { run?: string; env?: Record<string, string> }[] };
  const { jobs } = parse(readFileSync(join(APP, '.github', 'workflows', 'ci.yml'), 'utf8')) as {
    jobs: Record<string, Job>;
  };

  it.each(['mutation-plan', 'mutation-shard', 'mutation'])(
    '%s measures only the lines of a pull request opened before another merged',
    (job) => {
      const dir = repo({ 'src/a.ts': 'export {};\n' });
      const git = (...args: string[]) => {
        const id = ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid'];
        const r = spawnSync('git', [...id, ...args], { cwd: dir, encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
        return r.stdout.trim();
      };
      const opened = git('rev-parse', 'HEAD');
      git('checkout', '-q', '-b', 'mine');
      put(dir, { 'src/mine.ts': filler(3) });
      git('add', '.');
      git('commit', '-q', '-m', 'mine');
      const head = git('rev-parse', 'HEAD');
      git('checkout', '-q', 'main');
      put(dir, { 'src/theirs.ts': filler(1817) });
      git('add', '.');
      git('commit', '-q', '-m', 'another pull request merged');
      git('checkout', '-q', '--detach');
      git('merge', '-q', '--no-ff', '-m', 'refs/pull/7/merge', 'mine');
      const event: Record<string, string> = {
        'github.sha': git('rev-parse', 'HEAD'),
        'github.event.pull_request.base.sha': opened,
        'github.event.pull_request.head.sha': head,
      };
      const step = jobs[job].steps.find((s) => s.run?.includes('--changed "$BASE"'));
      const base = String(step?.env?.BASE).replace(/\$\{\{ (\S+) \}\}/g, (_, name) => event[name]);

      const listed = run(dir, '--changed', base, '--list', '--break', '50');
      expect(listed.stdout.trim(), listed.stderr).toBe('src/mine.ts:1-3');
      expect(JSON.parse(run(dir, '--changed', base, '--plan').stdout)).toEqual([1]);
    }
  );
});
