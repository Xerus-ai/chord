import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { readCiRan } from './lib/ci-ran.ts';
import { readDeployedTag } from './lib/deployed-tag.ts';
import { fail, info } from './lib/log.ts';
import {
  formatReleaseOutputs,
  readReleaseDecision,
  readTrialDecision,
} from './lib/release-preflight.ts';

/**
 * release.yml's preflight (devstation-pqub, C4): decides whether the CI-green commit `--sha`
 * is a release, a rerun of one, or neither, and writes the decision to $GITHUB_OUTPUT (or
 * prints it when that is unset). A release that fails a check ends with exit 1, naming it.
 * `--health-url` is the live sync server's /health, read only for a release: the tag it runs
 * starts the server range and the migration lint. GITHUB_REPOSITORY and GH_TOKEN (actions: read)
 * let it ask whether CI ran on the merge that moved an untagged version a later commit names.
 *
 *   node --experimental-strip-types scripts/release/release-preflight.ts --sha <commit> \
 *     --health-url <https://api.../health>
 *
 * `--trial <branch> --onto <main>` in place of `--sha` asks before the merge: exit 0 only when
 * merging the branch would make a release. It needs no GitHub, writes no output and moves no ref.
 */
const { values } = parseArgs({
  options: {
    sha: { type: 'string' },
    'health-url': { type: 'string' },
    trial: { type: 'string' },
    onto: { type: 'string' },
  },
  strict: true,
});
const healthUrl = values['health-url'];
const USAGE =
  'Usage: release-preflight.ts (--sha <commit> | --trial <branch> --onto <main>) --health-url <url>';
if (!healthUrl || Boolean(values.sha) === Boolean(values.trial)) fail(USAGE);
const readDeployed = async () => {
  const deployed = await readDeployedTag(healthUrl);
  info(`the server runs ${deployed ?? 'no release'}`);
  return deployed;
};
if (values.trial) {
  if (!values.onto) fail(USAGE);
  try {
    const { tag } = await readTrialDecision(process.cwd(), values.trial, values.onto, readDeployed);
    info(`merging ${values.trial} would release ${tag}`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  process.exit(0);
}
if (!values.sha) fail(USAGE);
const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GH_TOKEN;
if (!repo || !token) fail('release-preflight.ts needs GITHUB_REPOSITORY and GH_TOKEN');

let decision;
try {
  decision = await readReleaseDecision(process.cwd(), values.sha, readDeployed, async (merge) => {
    const ran = await readCiRan('https://api.github.com', repo, token, merge);
    info(`CI ${ran ? 'ran' : 'never ran'} on ${merge}`);
    return ran;
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

const outputs = formatReleaseOutputs(decision);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs);
if (!decision.release) {
  info(`not a release: ${decision.reason}`);
} else {
  info(`${decision.rerun ? 'rerun of' : 'release'} ${decision.tag}`);
  for (const line of outputs.trim().split('\n')) info(line);
}
