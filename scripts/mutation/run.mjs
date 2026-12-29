#!/usr/bin/env node
// Mutation testing of the changed code (devstation-2dgv.115): gate verify's check that the tests
// of a change test it, in place of the agent watching its own test fail.
//
//   pnpm run test:mutation --changed <base> --break <score> [--list]
//   ... --changed <base> --plan                        the shards of the change, a JSON list
//   ... --changed <base> --shard <k>                   run shard k, write reports/mutation/shard-<k>.json
//   ... --changed <base> --break <score> --join <dir>  judge the shards' reports in <dir>
//
// The changed lines of non-test source under src/ and server/src (`git diff -U0` of the working
// tree against the fork point of HEAD and <base>, `git merge-base`, so commits the base gained
// after the branch are never the change, nor is a line that differs only in white space; plus
// untracked files whole) go to Stryker as `--mutate file:a-b`
// ranges, run through stryker.config.mjs. Every surviving mutant is printed and written to
// survivors.txt beside the JSON report; the run exits 1 when the score on those lines (killed, timed
// out, stopping a test file from loading or throwing past its tests, over those plus survived and not covered) is below --break. No changed source line:
// it says so and exits 0 without starting Stryker. --list prints the ranges and exits. Exit 2:
// it cannot measure (bad arguments, git or Stryker failing, no report).
//
// CI splits a large change over parallel jobs (shards.mjs, devstation-zb8y.1): a job for --plan, one
// for each --shard, and one that judges with --join, which exits 2 when any shard's report is missing
// or is not of this change. A change of no source line passes there without a report being read.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESCAPED_FROM } from './escaped-errors.mjs';
import { joinShards, Refusal, shardCount, shardFile, shardRecord } from './shards.mjs';

const ROOTS = ['src/', 'server/src/'];
const CODE = /\.[cm]?[jt]sx?$/;
// Test files and the folders that hold tests or their support (vitest skips `_*` folders too).
const TEST =
  /(?:^|\/)(?:_[^/]*|__tests__|tests?|test-support)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.ts$/;
const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;
const KILLED = new Set(['Killed', 'Timeout']);
const ALIVE = new Set(['Survived', 'NoCoverage']);
const REPORTS = join('reports', 'mutation');
// Not a verdict on the tests: the runner failed (RuntimeError) or the mutant was not run.
const UNMEASURED = new Set(['RuntimeError', 'CompileError', 'Ignored', 'Pending']);

// The vitest runner's words for a test file that failed before any of its tests ran, then the file. A
// dead worker reads the same without a file, and Stryker's own failures read otherwise. The first run,
// without a mutant, had to pass, so here the mutant stopped a module from loading (devstation-zb8y.2).
const COULD_NOT_LOAD =
  /^An error occurred outside of a test run: (?!\w*Error: )[^\n]*?\.(?:test|spec)\.[cm]?[jt]sx?: /;

// An error the mutant threw where no test could catch it, as escaped-errors.mjs names it.
const ESCAPED = new RegExp(`^An error occurred outside of a test run: Error: ${ESCAPED_FROM}`);

export function isSource(path) {
  return ROOTS.some((r) => path.startsWith(r)) && CODE.test(path) && !TEST.test(path);
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Refusal(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

/** `file:a-b` for each run of changed lines of non-test source since its fork point from base. */
export function changedRanges(cwd, base) {
  const out = [];
  let path = null;
  const fork = git(cwd, 'merge-base', 'HEAD', base).trim();
  const diff = git(
    cwd,
    'diff',
    '-U0',
    '--no-color',
    '--no-renames',
    '--no-ext-diff',
    // Code a change only moved to the right is not its own to test (devstation-zb8y.4).
    '--ignore-all-space',
    // Fixed prefixes: diff.mnemonicPrefix or diff.noprefix would otherwise drop every hunk.
    '--src-prefix=a/',
    '--dst-prefix=b/',
    fork,
    '--',
    'src',
    'server/src'
  );
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      path = line.startsWith('+++ b/') ? line.slice(6) : null;
      continue;
    }
    const m = HUNK.exec(line);
    const count = m ? Number(m[2] ?? 1) : 0;
    if (m && path && isSource(path) && count > 0) {
      const start = Number(m[1]);
      out.push(`${path}:${start}-${start + count - 1}`);
    }
  }
  const untracked = git(
    cwd,
    'ls-files',
    '--others',
    '--exclude-standard',
    '--',
    'src',
    'server/src'
  );
  for (const file of untracked.split(/\r?\n/).filter(isSource)) {
    const lines = readFileSync(join(cwd, file), 'utf8').split(/\r?\n/);
    const count = lines.at(-1) === '' ? lines.length - 1 : lines.length;
    if (count > 0) out.push(`${file}:1-${count}`);
  }
  return out;
}

function parse(argv) {
  const a = { list: false, plan: false };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].slice(2);
    if (argv[i] === '--list' || argv[i] === '--plan') a[name] = true;
    else if (['--changed', '--break', '--shard', '--join'].includes(argv[i])) {
      a[name] = argv[++i];
      if (!a[name]) throw new Refusal(`--${name} needs a value`);
    } else throw new Refusal(`unknown argument ${argv[i]}`);
  }
  if (!a.changed) throw new Refusal('--changed <base> is required');
  if ([a.list, a.plan, a.shard, a.join].filter(Boolean).length > 1)
    throw new Refusal('--list, --plan, --shard and --join are one command each');
  if (a.plan || a.shard) return a;
  const score = Number(a.break);
  if (a.break === undefined || !Number.isFinite(score) || score < 0 || score > 100)
    throw new Refusal('--break <score> (0-100) is required: the score below which the run fails');
  return { ...a, break: score };
}

/** {file: [[a, b]]} of `file:a-b` ranges. */
function byFile(ranges) {
  const out = {};
  for (const r of ranges) {
    const m = /^(.*):(\d+)-(\d+)$/.exec(r);
    (out[m[1]] ??= []).push([Number(m[2]), Number(m[3])]);
  }
  return out;
}

/** Score, survivors and counts of a Stryker JSON report, over the mutants inside ranges only. */
export function judge(report, ranges) {
  const within = byFile(ranges);
  let killed = 0;
  const survivors = [];
  const errors = [];
  const unmeasured = [];
  const caughtOutside = [];
  for (const [name, { mutants }] of Object.entries(report.files)) {
    const file = name.split('\\').join('/');
    for (const m of mutants) {
      const line = m.location.start.line;
      if (!(within[file] ?? []).some(([a, b]) => line >= a && line <= b)) continue;
      const shown = `${file}:${line} ${m.mutatorName}: ${String(m.replacement).split(/\s+/).join(' ')}`;
      const reason = m.statusReason ?? '';
      const caught = COULD_NOT_LOAD.test(reason)
        ? 'a test file could not load'
        : ESCAPED.test(reason) && 'its error escaped a test';
      if (m.status === 'RuntimeError' && caught) {
        killed++;
        caughtOutside.push(`killed (${caught}) ${shown}`);
      } else if (m.status === 'RuntimeError') errors.push(`error ${shown}`);
      else if (UNMEASURED.has(m.status)) unmeasured.push(`not measured (${m.status}) ${shown}`);
      if (KILLED.has(m.status)) killed++;
      else if (ALIVE.has(m.status)) {
        const tag = m.status === 'NoCoverage' ? 'survived (no coverage)' : 'survived';
        survivors.push(`${tag} ${shown}`);
      }
    }
  }
  return {
    killed,
    total: killed + survivors.length,
    survivors: survivors.sort(),
    errors: errors.sort(),
    unmeasured: unmeasured.sort(),
    caughtOutside: caughtOutside.sort(),
  };
}

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
}

/** Stryker's report on the ranges; with a shard (`<k>/<of>`), only its own mutants ran. */
async function measure(cwd, ranges, shard) {
  const configFile = join(cwd, 'stryker.config.mjs');
  const config = (await import(pathToFileURL(configFile).href)).default;
  const reportFile = join(cwd, config.jsonReporter?.fileName ?? join(REPORTS, 'mutation.json'));
  rmSync(reportFile, { force: true });
  const core = createRequire(join(cwd, 'package.json')).resolve(
    '@stryker-mutator/core/package.json'
  );
  const bin = join(dirname(core), JSON.parse(readFileSync(core, 'utf8')).bin.stryker);
  const stryker = (...extra) =>
    spawnSync(process.execPath, [bin, 'run', configFile, '--mutate', ranges.join(','), ...extra], {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, ...(shard && { MUTATION_SHARD: shard }) },
    });
  const plugin = fileURLToPath(new URL('./shard-runner.mjs', import.meta.url));
  const runner = ['--appendPlugins', plugin, '--testRunner', 'vitest-shard'];
  const r = shard ? stryker(...runner, '--reporters', 'json') : stryker(...runner);
  if (r.status !== 0) throw new Refusal(`Stryker exited ${r.status ?? r.signal}`);
  // No test reaches the changed files (allowEmpty): Stryker ends without a report. That is
  // untested code, so its mutants are listed through the command runner, which runs no test, and
  // each reads as not covered.
  let uncovered = false;
  if (!existsSync(reportFile)) {
    console.log(
      'mutation: no test reaches the changed lines: listing their mutants as not covered'
    );
    const none = stryker(
      '--testRunner',
      'command',
      '--commandRunner.command',
      'node -e 0',
      '--coverageAnalysis',
      'off'
    );
    if (none.status !== 0 || !existsSync(reportFile))
      throw new Refusal(
        `Stryker exited ${none.status ?? none.signal} without a report at ${reportFile}`
      );
    uncovered = true;
  }
  console.log(`mutation: report ${reportFile}`);
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  if (uncovered)
    for (const { mutants } of Object.values(report.files))
      for (const m of mutants) if (m.status === 'Survived') m.status = 'NoCoverage';
  return report;
}

/** Runs shard k of the change and writes its report, an empty one for a change of no source line:
 *  CI uploads the file of every shard. */
async function runShard(cwd, ranges, k) {
  const of = shardCount(ranges);
  const shard = Number(k);
  if (!Number.isInteger(shard) || shard < 1 || shard > of)
    throw new Refusal(`--shard ${k}: this change has shards 1 to ${of}`);
  console.log(`mutation: shard ${shard} of ${of}, ${ranges.length} changed ranges`);
  const report = ranges.length ? await measure(cwd, ranges, `${shard}/${of}`) : { files: {} };
  const file = shardFile(join(cwd, REPORTS), shard);
  writeAtomic(file, JSON.stringify(shardRecord(report, ranges, shard)));
  console.log(`mutation: shard report ${file}`);
  return 0;
}

async function main(argv, cwd) {
  const a = parse(argv);
  const ranges = changedRanges(cwd, a.changed);
  if (a.plan) {
    console.log(JSON.stringify(Array.from({ length: shardCount(ranges) }, (_, i) => i + 1)));
    return 0;
  }
  if (a.shard) return runShard(cwd, ranges, a.shard);
  if (ranges.length === 0) {
    console.log(
      `mutation: nothing to mutate (no changed non-test source line under src/ or server/src since ${a.changed})`
    );
    return 0;
  }
  if (a.list) {
    for (const r of ranges) console.log(r);
    return 0;
  }
  console.log(`mutation: ${ranges.length} changed ranges since ${a.changed}`);
  const report = a.join ? joinShards(join(cwd, a.join), ranges) : await measure(cwd, ranges);
  const judged = judge(report, ranges);
  writeAtomic(join(cwd, REPORTS, 'survivors.txt'), judged.survivors.map((s) => `${s}\n`).join(''));
  const { code, lines } = decide(judged, a.break);
  for (const l of lines) (code === 2 ? console.error : console.log)(l);
  return code;
}

/** The exit code and the lines to print for a judged report: 2 when a mutant on the changed
 *  lines ended in a runtime error that is not its own doing (the tests could not judge it), 0 with nothing to mutate or at
 *  or above the break, else 1. */
export function decide(
  { killed, total, survivors, errors, unmeasured, caughtOutside = [] },
  breakAt
) {
  const lines = [...errors, ...unmeasured, ...caughtOutside];
  if (errors.length)
    return {
      code: 2,
      lines: [
        ...lines,
        `mutation: ${errors.length} mutants on the changed lines ended in a runtime error (above): the tests could not judge them`,
      ],
    };
  if (total === 0)
    return {
      code: 0,
      lines: [
        ...lines,
        'mutation: nothing to mutate (Stryker found no mutant on the changed lines)',
      ],
    };
  lines.push(
    ...survivors,
    `mutation: score ${Math.floor((killed * 100) / total)}% (${killed} of ${total} killed), break ${breakAt}%`
  );
  if (killed * 100 >= breakAt * total) return { code: 0, lines };
  lines.push(
    'mutation: below the break: strengthen the tests that should kill each survivor above, then the code if it is still below'
  );
  return { code: 1, lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // By its long name on Windows: Stryker finds a file's tests by comparing paths with vitest's.
  main(process.argv.slice(2), realpathSync.native(process.cwd())).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`mutation: ${e instanceof Refusal ? e.message : e.stack}`);
      process.exit(2);
    }
  );
}
