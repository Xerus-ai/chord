#!/usr/bin/env node
// Whether GitHub may merge a PR by itself (devstation-4x42.57). The auto-merge workflow writes the
// PR (`gh pr view --json number,state,isDraft,headRefOid,baseRefName,autoMergeRequest,changedFiles`),
// its files (`gh api --paginate .../pulls/<n>/files`, one JSON object a line), the head's statuses
// (`gh api --paginate .../commits/<sha>/statuses`, one JSON object a line, each with its creator)
// and its check runs (`.../check-runs`) to files; this prints one JSON line {action, reason}:
//   enable   auto-merge is off, and the PR is open into the base at this head, every check run
//            succeeded, the verifier's and the harness's verdict statuses are success, and the
//            risk tier is low or high
//   disable  auto-merge is on and something blocks: a failed check, a failed verdict, a critical
//            tier
//   none     nothing to do now, with why (a check still runs, a status is missing, already on)
// GitHub lists a job that needs others only once they ended, so the listed checks can all be green
// before ci.yml's mutation score exists: a listed plan without a score waits (devstation-zb8y.1).
// The workflow gives one page of 100 checks, each mutation shard being one: a list shorter than its
// total_count waits too, so a head past 100 is merged by hand.
// Three tiers (devstation-2dgv.114, the user's decision 2026-12-26): only a critical PR waits for
// the user, who merges it; low and high merge themselves. The tier is the strictest of two: every
// `risk-tier` status the harness posts (`low`, `high: <why>` or `critical: <why>`), and the one
// computed here from the PR's files against `--tiers`, the default branch's
// .github/risk-tiers.json, since the agents hold the token that posts statuses. A file list
// GitHub cut short (fewer files than changedFiles) or could not give is critical; a tier list
// without critical_paths exits 2. Bad input exits 2, so nothing is enabled.
// The verifier's status counts only from `--trusted-creator`, the login GitHub gives the
// chord-verifier App's statuses (`chord-verifier[bot]`, devstation-4x42.248): the agents' token can
// post any context, so a status of that context from any other identity is absent. The tier's
// status needs no such trust: it can only make the computed tier stricter, and every one on the
// head counts, so a `critical` stays critical whatever is posted after it (devstation-4x42.270).
// `--permit-context` is still accepted from the workflow's call; no tier waits for a permit now.
// Both reviewers gate the merge (devstation-2dgv.131: PR #53 merged on the App's APPROVE while the
// harness's verdict was REQUEST_CHANGES). verify-run.py posts the harness's verdict on the head;
// the tier list's `harness_verdict` {context, creator} names its context and the one login whose
// success counts (the harness's token). The tier list is the default branch's, so a PR cannot
// name another; a PR's own workflow posts as github-actions[bot], so its success is absent. A
// failure or error of that context counts from any creator and stays on the head, as a posted
// critical does: a later success does not undo a REQUEST_CHANGES. The harness's token is held by
// the harness's sessions, so this guards against a PR and a missed review, not a session that
// forges its own verdict; that is the App's review's job. A pull request from a cloud session, which
// cannot post it, is reviewed against its ticket on GitHub: `ticket_review_creator` is the App that
// posts that review's verdict under the same context (devstation-2dgv.236).
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const PASSED = new Set(['success', 'neutral', 'skipped']);
// ci.yml's job names: the plan is listed from the start of a PR's run, the score after the shards.
const MUTATION_PLAN = 'mutation plan (Linux)';
const MUTATION_SCORE = 'mutation (Linux)';

function fail(message) {
  process.stderr.write(`auto-merge: ${message}\n`);
  process.exit(2);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return fail(`cannot read ${file}: ${error.message}`);
  }
}

/** The head's statuses (one JSON object a line, as `gh api --paginate --jq '.[]'` prints them). */
function readStatuses(file) {
  try {
    const lines = readFileSync(file, 'utf8').split('\n');
    return lines.filter((l) => l.trim()).map((l) => JSON.parse(l));
  } catch (error) {
    return fail(`cannot read ${file}: ${error.message}`);
  }
}

/** context -> the newest status of it, where a guarded context (the verifier) counts only a
 *  status whose creator is the trusted login (devstation-4x42.248). Newest is the highest id:
 *  GitHub numbers statuses in the order they are created. */
export function latestStatuses(list, trusted, guarded) {
  const out = new Map();
  for (const s of list) {
    if (typeof s?.context !== 'string' || typeof s?.state !== 'string' || !Number.isInteger(s?.id))
      throw new Error(`a status without context, state or id: ${JSON.stringify(s)}`);
    if (guarded.includes(s.context) && s.creator?.login !== trusted) continue;
    const seen = out.get(s.context);
    if (!seen || s.id > seen.id) out.set(s.context, s);
  }
  return out;
}

/** The PR's files, or null when the workflow could not list them (no file, or a line not JSON). */
export function readFiles(file) {
  if (!existsSync(file)) return null;
  try {
    const lines = readFileSync(file, 'utf8').split('\n');
    return lines.filter((l) => l.trim()).map((l) => JSON.parse(l));
  } catch {
    return null;
  }
}

/** A risk-tiers.json glob as a regex, as the harness's risk_tier.py reads it: ** any folders,
 *  * within one folder, ? one character. */
function globRegex(glob) {
  let out = '';
  for (let i = 0; i < glob.length; ) {
    if (glob.startsWith('**/', i)) [out, i] = [`${out}(?:.*/)?`, i + 3];
    else if (glob.startsWith('**', i)) [out, i] = [`${out}.*`, i + 2];
    else if (glob[i] === '*') [out, i] = [`${out}[^/]*`, i + 1];
    else if (glob[i] === '?') [out, i] = [`${out}[^/]`, i + 1];
    else [out, i] = [out + glob[i].replace(/[.+^${}()|[\]\\]/g, '\\$&'), i + 1];
  }
  return new RegExp(`^${out}$`);
}

/** { critical, high }: why the PR's own change is of each tier; both empty when it is low. */
export function computedTier(tiers, files, changedFiles) {
  if (files === null) return { critical: ['the file list could not be read'], high: [] };
  const critical = [];
  const high = [];
  if (files.length < changedFiles)
    critical.push(`the file list holds ${files.length} of ${changedFiles} changed files`);
  const paths = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  for (const [globs, out] of [
    [tiers.critical_paths, critical],
    [tiers.high_paths, high],
  ]) {
    for (const glob of globs) {
      const re = globRegex(glob);
      const hit = paths.find((p) => re.test(p));
      if (hit) out.push(`${glob} matched ${hit}`);
    }
  }
  const uncounted = tiers.uncounted.map(globRegex);
  const counted = files.filter((f) => !uncounted.some((re) => re.test(f.filename)));
  const lines = counted.reduce((n, f) => n + (Number(f.changes) || 0), 0);
  if (lines > tiers.max_changed_lines)
    high.push(
      `${lines} counted lines changed, more than max_changed_lines ${tiers.max_changed_lines}`
    );
  return { critical, high };
}

/** The runs without the cancelled ones a later run of their workflow replaced: a newer check suite
 *  of the head with a check of the same name as one in theirs. A run cancelled before its matrix was
 *  expanded leaves a check named `... ${{ matrix.shard }} ...`, which no later run has, so the
 *  newest of each name alone would keep it for ever (devstation-2dgv.179). */
function withoutReplaced(runs) {
  const suites = new Map();
  for (const { check_suite: suite, name } of runs) {
    if (!suite) continue;
    if (!suites.has(suite.id)) suites.set(suite.id, new Set());
    suites.get(suite.id).add(name);
  }
  const replaced = (id) =>
    [...suites].some(
      ([newer, names]) => newer > id && [...suites.get(id)].some((name) => names.has(name))
    );
  return runs.filter(
    (r) => !(r.conclusion === 'cancelled' && r.check_suite && replaced(r.check_suite.id))
  );
}

/** The latest run of each check name, without the workflow's own jobs. */
function latestRuns(runs, ignored) {
  const byName = new Map();
  for (const run of withoutReplaced(runs)) {
    if (ignored.includes(run.name)) continue;
    const seen = byName.get(run.name);
    if (!seen || (run.id ?? 0) > (seen.id ?? 0)) byName.set(run.name, run);
  }
  return [...byName.values()];
}

const trustedCreators = (harness) => [harness.creator, harness.ticket_review_creator];

/** The harness's verdict on the head: a block (any failure or error, from anyone), an APPROVE
 *  (a success from a trusted creator), or null (none yet, or only pending). */
function harnessVerdict(statusList, harness) {
  const posts = statusList.filter((s) => s.context === harness.context);
  const failed = posts
    .filter((s) => s.state !== 'success' && s.state !== 'pending')
    .sort((a, b) => b.id - a.id)[0];
  if (failed) return { block: `${harness.context} is ${failed.state}: ${failed.description}` };
  const trusted = posts.some(
    (s) => s.state === 'success' && trustedCreators(harness).includes(s.creator?.login)
  );
  return trusted ? { approve: true } : null;
}

/** { ok } | { block } | { wait }, each with why. tierPosts: every `risk-tier` status on the head,
 *  not only the newest: any creator may post one, so a later `low` must not undo a `critical`
 *  (devstation-4x42.270). A tier can only get stricter on a head; a new head starts over. */
function judge(pr, statuses, tierPosts, runs, computed, opts) {
  if (pr.state !== 'OPEN') return { wait: `the PR is ${String(pr.state).toLowerCase()}` };
  if (pr.isDraft) return { wait: 'the PR is a draft' };
  if (pr.baseRefName !== opts.base)
    return { wait: `the PR merges into ${pr.baseRefName}, not ${opts.base}` };
  if (pr.headRefOid !== opts.sha)
    return { wait: `the PR head moved to ${pr.headRefOid}; ${opts.sha} is not its head` };
  const latest = latestRuns(runs, opts.ignore);
  const failed = latest.find((r) => r.status === 'completed' && !PASSED.has(r.conclusion));
  if (failed) return { block: `check ${failed.name} is ${failed.conclusion}` };
  const verifier = statuses.get(opts.verifier);
  if (verifier && verifier.state !== 'success' && verifier.state !== 'pending')
    return { block: `${opts.verifier} is ${verifier.state}: ${verifier.description}` };
  const harness = harnessVerdict(opts.statusList, opts.harness);
  if (harness?.block) return { block: harness.block };
  if (tierPosts.length === 0) return { wait: `no ${opts.tier} status on the head yet` };
  if (!verifier || verifier.state === 'pending')
    return { wait: `no ${opts.verifier} status on the head yet` };
  if (!harness)
    return {
      wait: `no ${opts.harness.context} APPROVE from ${trustedCreators(opts.harness).join(' or ')} on the head yet`,
    };
  if (latest.length === 0) return { wait: 'no check run on the head yet' };
  if (runs.length < opts.total) return { wait: `${runs.length} of ${opts.total} checks read` };
  const running = latest.find((r) => r.status !== 'completed');
  if (running) return { wait: `check ${running.name} is ${running.status}` };
  const listed = (name) => latest.some((r) => r.name === name);
  if (listed(MUTATION_PLAN) && !listed(MUTATION_SCORE))
    return { wait: `no check ${MUTATION_SCORE} on the head yet` };
  const posted = { critical: new Set(), high: new Set() };
  for (const post of tierPosts) {
    const text = String(post.description);
    const level = text.split(':')[0].trim();
    if (level !== 'low' && level !== 'high' && level !== 'critical')
      return { block: `${opts.tier} status reads '${text}', not low, high or critical` };
    if (level !== 'low')
      posted[level].add(text.slice(level.length + 1).trim() || `posted ${level}`);
  }
  const critical = [...posted.critical, ...computed.critical];
  if (critical.length > 0) return { block: `critical (${critical.join('; ')}): the user merges` };
  const high = [...posted.high, ...computed.high];
  if (high.length > 0)
    return {
      ok: `high tier (${high.join('; ')}), every check green, verifier and harness APPROVE`,
    };
  return { ok: 'low tier, every check green, verifier and harness APPROVE' };
}

export function decide(pr, statusList, checks, computed, opts) {
  const statuses = latestStatuses(statusList, opts.trusted, [opts.verifier]);
  const tierPosts = statusList.filter((s) => s.context === opts.tier);
  const verdict = judge(pr, statuses, tierPosts, checks.check_runs ?? [], computed, {
    ...opts,
    statusList,
    total: checks.total_count,
  });
  const on = pr.autoMergeRequest != null;
  if (verdict.ok)
    return on
      ? { action: 'none', reason: `auto-merge is on: ${verdict.ok}` }
      : { action: 'enable', reason: verdict.ok };
  if (verdict.block) return { action: on ? 'disable' : 'none', reason: verdict.block };
  return { action: 'none', reason: verdict.wait };
}

export function readTiers(file) {
  const tiers = readJson(file);
  const listed = (k) => Array.isArray(tiers[k]) && tiers[k].every((g) => typeof g === 'string');
  const lists = ['critical_paths', 'critical_labels', 'high_paths', 'uncounted'];
  if (!lists.every(listed) || !Number.isInteger(tiers.max_changed_lines))
    fail(
      `${file} needs critical_paths, high_paths and uncounted (lists of globs), critical_labels (a list) and max_changed_lines (a number)`
    );
  const hv = tiers.harness_verdict;
  if (
    !hv ||
    typeof hv.context !== 'string' ||
    !hv.context ||
    typeof hv.creator !== 'string' ||
    !hv.creator ||
    typeof hv.ticket_review_creator !== 'string' ||
    !hv.ticket_review_creator
  )
    fail(
      `${file} needs harness_verdict {context, creator, ticket_review_creator}: the harness verdict a merge waits for`
    );
  return tiers;
}

function main() {
  const { values } = parseArgs({
    options: {
      sha: { type: 'string' },
      pr: { type: 'string' },
      files: { type: 'string' },
      status: { type: 'string' },
      checks: { type: 'string' },
      tiers: { type: 'string' },
      base: { type: 'string' },
      'tier-context': { type: 'string' },
      'verifier-context': { type: 'string' },
      'permit-context': { type: 'string' },
      'trusted-creator': { type: 'string' },
      'ignore-check': { type: 'string', multiple: true, default: [] },
    },
  });
  const required = ['sha', 'pr', 'files', 'status', 'checks', 'tiers', 'base'];
  required.push('tier-context', 'verifier-context', 'trusted-creator');
  const missing = required.filter((k) => !values[k]);
  if (missing.length) fail(`missing --${missing.join(', --')}`);
  const opts = {
    sha: values.sha,
    base: values.base,
    tier: values['tier-context'],
    verifier: values['verifier-context'],
    trusted: values['trusted-creator'],
    ignore: values['ignore-check'],
  };
  const pr = readJson(values.pr);
  if (!Number.isInteger(pr.changedFiles)) fail(`${values.pr} has no changedFiles`);
  const tiers = readTiers(values.tiers);
  opts.harness = tiers.harness_verdict;
  const computed = computedTier(tiers, readFiles(values.files), pr.changedFiles);
  let result;
  try {
    result = decide(pr, readStatuses(values.status), readJson(values.checks), computed, opts);
  } catch (error) {
    fail(error.message);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
