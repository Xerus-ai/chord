#!/usr/bin/env node
// Mutation testing of the changed code (devstation-2dgv.115): gate verify's check that the tests
// of a change test it, in place of the agent watching its own test fail.
//
//   pnpm run test:mutation --changed <base> --break <score> [--list]
//
// The changed lines of non-test source under src/ and server/src (`git diff -U0` of the working
// tree against the fork point of HEAD and <base>, `git merge-base`, so commits the base gained
// after the branch are never the change; plus untracked files whole) go to Stryker as `--mutate file:a-b`
// ranges, run through stryker.config.mjs. Every surviving mutant is printed and written to
// survivors.txt beside the JSON report; the run exits 1 when the score on those lines (killed or
// timed out, over those plus survived and not covered) is below --break. No changed source line:
// it says so and exits 0 without starting Stryker. --list prints the ranges and exits. Exit 2:
// it cannot measure (bad arguments, git or Stryker failing, no report).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOTS = ['src/', 'server/src/'];
const CODE = /\.[cm]?[jt]sx?$/;
// Test files and the folders that hold tests or their support (vitest skips `_*` folders too).
const TEST =
  /(?:^|\/)(?:_[^/]*|__tests__|tests?|test-support)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.ts$/;
const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;
const KILLED = new Set(['Killed', 'Timeout']);
const ALIVE = new Set(['Survived', 'NoCoverage']);
// Not a verdict on the tests: the runner failed (RuntimeError) or the mutant was not run.
const UNMEASURED = new Set(['RuntimeError', 'CompileError', 'Ignored', 'Pending']);

class Refusal extends Error {}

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
  const a = { list: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--list') a.list = true;
    else if (argv[i] === '--changed' || argv[i] === '--break') a[argv[i].slice(2)] = argv[++i];
    else throw new Refusal(`unknown argument ${argv[i]}`);
  }
  if (!a.changed) throw new Refusal('--changed <base> is required');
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
  for (const [name, { mutants }] of Object.entries(report.files)) {
    const file = name.split('\\').join('/');
    for (const m of mutants) {
      const line = m.location.start.line;
      if (!(within[file] ?? []).some(([a, b]) => line >= a && line <= b)) continue;
      const shown = `${file}:${line} ${m.mutatorName}: ${String(m.replacement).split(/\s+/).join(' ')}`;
      if (m.status === 'RuntimeError') errors.push(`error ${shown}`);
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
  };
}

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
}

async function main(argv, cwd) {
  const a = parse(argv);
  const ranges = changedRanges(cwd, a.changed);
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
  const configFile = join(cwd, 'stryker.config.mjs');
  const config = (await import(pathToFileURL(configFile).href)).default;
  const reportFile = join(cwd, config.jsonReporter?.fileName ?? 'reports/mutation/mutation.json');
  rmSync(reportFile, { force: true });
  const core = createRequire(join(cwd, 'package.json')).resolve(
    '@stryker-mutator/core/package.json'
  );
  const bin = join(dirname(core), JSON.parse(readFileSync(core, 'utf8')).bin.stryker);
  console.log(`mutation: ${ranges.length} changed ranges since ${a.changed}`);
  const stryker = (...extra) =>
    spawnSync(process.execPath, [bin, 'run', configFile, '--mutate', ranges.join(','), ...extra], {
      cwd,
      stdio: 'inherit',
    });
  const r = stryker();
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
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  if (uncovered)
    for (const { mutants } of Object.values(report.files))
      for (const m of mutants) if (m.status === 'Survived') m.status = 'NoCoverage';
  const judged = judge(report, ranges);
  writeAtomic(
    join(dirname(reportFile), 'survivors.txt'),
    judged.survivors.map((s) => `${s}\n`).join('')
  );
  const { code, lines } = decide(judged, a.break);
  for (const l of lines) (code === 2 ? console.error : console.log)(l);
  console.log(`mutation: report ${reportFile}`);
  return code;
}

/** The exit code and the lines to print for a judged report: 2 when a mutant on the changed
 *  lines ended in a runtime error (the tests could not judge it), 0 with nothing to mutate or at
 *  or above the break, else 1. */
export function decide({ killed, total, survivors, errors, unmeasured }, breakAt) {
  const lines = [...errors, ...unmeasured];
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
  main(process.argv.slice(2), process.cwd()).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`mutation: ${e instanceof Refusal ? e.message : e.stack}`);
      process.exit(2);
    }
  );
}
