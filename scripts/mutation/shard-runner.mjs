// The Stryker plugin every run goes through (devstation-zb8y.1, .3): the vitest runner, with two
// additions.
//
// A shard is asked for every mutant of the change and runs only those of the shard in MUTATION_SHARD
// (`<k>/<of>`). The others end at once, without a test: run.mjs marks them as another shard's, whatever
// is answered here. A Stryker checker could leave them out too, but with one it starts a second test
// runner beside the first (concurrency 1 included), and the suites' fixed ports collide.
//
// An error thrown where no test can catch it reaches vitest's main process as an object that Stryker
// crashes on when it prints it: it is made an Error that names the test file it escaped from.
import { strykerPlugins as vitestPlugins } from '@stryker-mutator/vitest-runner';
import { ESCAPED_FROM, ownerOf } from './shards.mjs';

const vitest = vitestPlugins.find((p) => p.name === 'vitest');

// What vitest calls an error that a test file left uncaught. A worker that died has another type, and
// no test file with it.
const ESCAPED = new Set(['Uncaught Exception', 'Unhandled Rejection']);

function nameEscapedErrors(state) {
  const catchError = state.catchError.bind(state);
  state.catchError = (error, type) => {
    const file = error?.VITEST_TEST_PATH;
    if (!ESCAPED.has(type) || !file) return catchError(error, type);
    return catchError(new Error(`${ESCAPED_FROM}${file}: ${error.message}`), type);
  };
}

function createRunner(injector) {
  const runner = vitest.factory(injector);
  const init = runner.init.bind(runner);
  runner.init = async () => {
    await init();
    nameEscapedErrors(runner.ctx.state);
  };
  if (!process.env.MUTATION_SHARD) return runner;
  const [shard, of] = process.env.MUTATION_SHARD.split('/').map(Number);
  const mutantRun = runner.mutantRun.bind(runner);
  runner.mutantRun = async (options) =>
    ownerOf(options.activeMutant.id, of) === shard
      ? mutantRun(options)
      : { status: 'error', errorMessage: 'runs in another shard' };
  return runner;
}
createRunner.inject = vitest.factory.inject;

export const strykerPlugins = [{ ...vitest, name: 'vitest-shard', factory: createRunner }];
