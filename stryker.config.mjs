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
  vitest: { configFile: 'vitest.config.ts', related: true },
  coverageAnalysis: 'perTest',
  reporters: ['json', 'clear-text'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  thresholds: { high: 80, low: 60, break: null },
};
