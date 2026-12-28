// Mutation testing of changed code (devstation-2dgv.115). Run through `pnpm run test:mutation
// --changed <base> --break <score>` (scripts/mutation/run.mjs), which passes the changed lines of
// non-test source as `--mutate file:a-b` ranges and judges the score against --break itself, so
// thresholds.break stays unset here. The vitest runner with perTest coverage runs, for each
// mutant, only the tests that executed its line; `related` narrows the dry run to the tests whose
// module graph reaches a mutated file. No incremental mode: it reuses earlier results while the
// tests' names and positions match, so an edited test helper or fixture would go unseen, and it
// puts old mutants outside this run's ranges back into the report.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  // Without node-codex and deploy-db, which need tools the mutation job lacks (vitest.mutation.config.ts).
  // Processes, as in the test run: in Stryker's default worker threads process.env is a copy, so a
  // suite that points HOME at its own folder would still read the user's from os.homedir().
  vitest: { configFile: 'vitest.mutation.config.ts', related: true, pool: 'forks' },
  coverageAnalysis: 'perTest',
  // One runner: the app's suites hold fixed ports (the browser stand-in at 63410, the lane-run
  // block at 50000), so a second runner's setup collides and its mutants read as errors or kills.
  concurrency: 1,
  // No test reaching the change (a types-only file, untested code) is a result, not a crash: the
  // mutants then read as not covered.
  allowEmpty: true,
  reporters: ['json', 'clear-text'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  thresholds: { high: 80, low: 60, break: null },
};
