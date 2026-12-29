// The Stryker plugin a shard runs through (devstation-zb8y.1): the vitest runner, asked for every
// mutant of the change and running only those of the shard in MUTATION_SHARD (`<k>/<of>`). The others
// end at once, without a test: run.mjs marks them as another shard's, whatever is answered here. A
// Stryker checker could leave them out too, but with one it starts a second test runner beside the
// first (concurrency 1 included), and the suites' fixed ports collide.
import { strykerPlugins as vitestPlugins } from '@stryker-mutator/vitest-runner';
import { ownerOf } from './shards.mjs';

const vitest = vitestPlugins.find((p) => p.name === 'vitest');

function createShardRunner(injector) {
  const [shard, of] = process.env.MUTATION_SHARD.split('/').map(Number);
  const runner = vitest.factory(injector);
  const mutantRun = runner.mutantRun.bind(runner);
  runner.mutantRun = async (options) =>
    ownerOf(options.activeMutant.id, of) === shard
      ? mutantRun(options)
      : { status: 'error', errorMessage: 'runs in another shard' };
  return runner;
}
createShardRunner.inject = vitest.factory.inject;

export const strykerPlugins = [{ ...vitest, name: 'vitest-shard', factory: createShardRunner }];
