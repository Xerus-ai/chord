import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * devstation-4x42.57: a low-tier PR merges with no human. The harness posts the change's risk tier
 * (`risk-tier`) and the verifier's verdict (`verifier`) as commit statuses on the head. The tier is
 * not taken on trust: the agents hold the token that posts statuses, so the auto-merge workflow
 * computes it again from the PR's changed files against `.github/risk-tiers.json` of the default
 * branch, and the stricter of the two decides. A file list GitHub cut short, or one it could not
 * give, is high. The workflow hands the PR, its files, its combined status and its check runs, as
 * `gh` prints them, to `scripts/auto-merge.mjs`, which answers enable, disable or none.
 * devstation-2dgv.114 (the user's decision 2026-12-26): three tiers, and only a critical PR waits for
 * the user; a high one merges itself on green checks and the verifier's APPROVE, as a low one does.
 * The script runs here as the workflow runs it: a node process reading files.
 */
const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(SCRIPTS, 'auto-merge.mjs');
const TIERS = join(SCRIPTS, '..', '.github', 'risk-tiers.json');
const WORKFLOW = join(SCRIPTS, '..', '.github', 'workflows', 'auto-merge.yml');
const SHA = 'a'.repeat(40);
const dir = mkdtempSync(join(tmpdir(), 'auto-merge-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * devstation-4x42.248: `verifier` counts only from the chord-verifier App. The statuses
 * are the head's list as GitHub gives it (`.../commits/<sha>/statuses`), each with its creator.
 * RECORDED is a real one: PR #11's head, where the harness posted `risk-tier` and `verifier` with
 * the agents' token (xerus-chord-bot), the token an agent could forge them with. An App's status
 * has the same shape with the App's bot user as creator (the App is not created yet, 4x42.246).
 */
const TRUSTED = 'chord-verifier[bot]';
const RECORDED = readFileSync(
  join(SCRIPTS, '_testing', 'auto-merge', 'statuses-c4e8148.jsonl'),
  'utf8'
)
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Status);
const TOKEN_USER = RECORDED[0].creator;
const APP_USER: Creator = { ...TOKEN_USER, login: TRUSTED, type: 'Bot', id: 900000001 };
type Creator = { login: string; type: string; id: number; [key: string]: unknown };
type Status = { context: string; state: string; description: string; id: number; creator: Creator };
let nextId = Math.max(...RECORDED.map((s) => s.id));
type Run = { name: string; status: string; conclusion: string | null };
type File = { filename: string; previous_filename?: string | null; changes: number };

const pr = (over: Record<string, unknown> = {}) => ({
  number: 7,
  state: 'OPEN',
  isDraft: false,
  headRefOid: SHA,
  baseRefName: 'main',
  autoMergeRequest: null,
  changedFiles: 1,
  ...over,
});
/** A status as GitHub lists it, newer than every one before it; by default the App's. */
const status = (
  context: string,
  state: string,
  description: string,
  creator: Creator = APP_USER
): Status => ({ ...RECORDED[0], context, state, description, id: ++nextId, creator });
// The harness posts the tier with the agents' token; it needs no trust (it only makes it stricter).
const tierLow = status('risk-tier', 'success', 'low', TOKEN_USER);
const tierHigh = status(
  'risk-tier',
  'success',
  'high: 783 counted lines changed, more than max_changed_lines 300',
  TOKEN_USER
);
const tierCritical = status('risk-tier', 'success', 'critical: label area:db', TOKEN_USER);
const approve = status('verifier', 'success', 'APPROVE, round 1');
const green: Run[] = [
  { name: 'lint, typecheck, test (Linux)', status: 'completed', conclusion: 'success' },
  { name: 'build (Windows)', status: 'completed', conclusion: 'success' },
  { name: 'leak scan', status: 'completed', conclusion: 'success' },
  { name: 'auto-merge decide', status: 'in_progress', conclusion: null },
];
const small: File[] = [{ filename: 'src/main/core/lanes/lane.ts', changes: 12 }];

/** files: the PR's file list as the workflow writes it (one JSON object a line); null: gh gave none.
 *  statuses: the head's, written as the workflow writes them (one JSON object a line). */
function run(
  p: object,
  statuses: object[],
  runs: Run[],
  files: File[] | null,
  extra: string[],
  tiers = TIERS
) {
  writeFileSync(join(dir, 'pr.json'), JSON.stringify(p));
  writeFileSync(join(dir, 'status.jsonl'), statuses.map((s) => JSON.stringify(s)).join('\n'));
  writeFileSync(
    join(dir, 'checks.json'),
    JSON.stringify({ total_count: runs.length, check_runs: runs })
  );
  rmSync(join(dir, 'files.jsonl'), { force: true });
  if (files)
    writeFileSync(join(dir, 'files.jsonl'), files.map((f) => JSON.stringify(f)).join('\n'));
  const args = ['--sha', SHA, '--base', 'main', '--tiers', tiers];
  for (const [flag, file] of [
    ['--pr', 'pr.json'],
    ['--files', 'files.jsonl'],
    ['--status', 'status.jsonl'],
    ['--checks', 'checks.json'],
  ])
    args.push(flag, join(dir, file));
  args.push('--tier-context', 'risk-tier', '--verifier-context', 'verifier');
  args.push('--permit-context', 'permit');
  args.push('--ignore-check', 'auto-merge hold', '--ignore-check', 'auto-merge decide');
  return spawnSync(process.execPath, [SCRIPT, ...args, ...extra], { encoding: 'utf8' });
}

/** devstation-2dgv.131: the harness's verdict (`harness-verdict`, posted by verify-run.py with the
 *  harness's token, xerus-chord-bot) gates the merge with the App's. The tests of other rules
 *  give every head the harness APPROVE, so each decides on the rule it names; decideRaw does not. */
const harnessApprove = status('harness-verdict', 'success', 'APPROVE, round 1', TOKEN_USER);

function decideRaw(p: object, statuses: object[], runs: Run[], files: File[] | null = small) {
  const r = run(p, statuses, runs, files, ['--trusted-creator', TRUSTED]);
  if (r.status !== 0) throw new Error(`auto-merge.mjs exited ${r.status}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout) as { action: string; reason: string };
}

function decide(p: object, statuses: object[], runs: Run[], files: File[] | null = small) {
  return decideRaw(p, [harnessApprove, ...statuses], runs, files);
}

/** The block of a critical PR: the user merges it (devstation-2dgv.114). */
const critical = (why: string) => `critical (${why}): the user merges`;
/** The enable of a high PR: it merges itself, as a low one does (devstation-2dgv.114). */
const highEnables = (why: string) => ({
  action: 'enable',
  reason: `high tier (${why}), every check green, verifier and harness APPROVE`,
});

describe('auto-merge of a low-tier PR (devstation-4x42.57)', () => {
  it('enables auto-merge for a low tier PR with green checks and an APPROVE verdict', () => {
    expect(decide(pr(), [tierLow, approve], green)).toEqual({
      action: 'enable',
      reason: 'low tier, every check green, verifier and harness APPROVE',
    });
    // Already on: nothing to do.
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    expect(decide(on, [tierLow, approve], green).action).toBe('none');
  });

  // PR 47 (devstation-mg6u.99) waited two days with every check green and the verifier's APPROVE,
  // only for its 783 lines: a high PR now merges itself.
  it('a high tier PR with green checks and an APPROVE verdict enables auto-merge', () => {
    expect(decide(pr(), [tierHigh, approve], green)).toEqual(
      highEnables('783 counted lines changed, more than max_changed_lines 300')
    );
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    expect(decide(on, [tierHigh, approve], green).action).toBe('none');
    // High is not a pass on the checks: a red one still turns auto-merge off.
    const red: Run[] = [
      ...green.slice(0, 2),
      { name: 'leak scan', status: 'completed', conclusion: 'failure' },
    ];
    expect(decide(on, [tierHigh, approve], red).action).toBe('disable');
  });

  it('a critical tier PR is blocked for the user, whatever else is green', () => {
    expect(decide(pr(), [tierCritical, approve], green)).toEqual({
      action: 'none',
      reason: critical('label area:db'),
    });
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    expect(decide(on, [tierCritical, approve], green)).toEqual({
      action: 'disable',
      reason: critical('label area:db'),
    });
    // No status opens it: not the App's permit, which no tier reads now.
    const permit = status('permit', 'success', 'granted');
    expect(decide(pr(), [tierCritical, approve, permit], green).action).toBe('none');
  });

  it('a posted low tier on a head touching src/main/db is critical', () => {
    const db: File[] = [...small, { filename: 'src/main/db/schema.ts', changes: 1 }];
    const r = decide(pr({ changedFiles: 2 }), [tierLow, approve], green, db);
    expect(r).toEqual({
      action: 'none',
      reason: critical('src/main/db/** matched src/main/db/schema.ts'),
    });
    // A posted high does not lower it either.
    expect(decide(pr({ changedFiles: 2 }), [tierHigh, approve], green, db).action).toBe('none');
    // A rename out of a critical path is still a change to it.
    const moved: File[] = [
      { filename: 'src/main/x.ts', previous_filename: 'src/main/db/x.ts', changes: 0 },
    ];
    expect(decide(pr(), [tierLow, approve], green, moved).reason).toBe(
      critical('src/main/db/** matched src/main/db/x.ts')
    );
  });

  it('a PR changing the tier list, a workflow or the decision script is critical', () => {
    for (const filename of [
      '.github/risk-tiers.json',
      '.github/workflows/ci.yml',
      'scripts/auto-merge.mjs',
    ]) {
      const r = decide(pr(), [tierLow, approve], green, [{ filename, changes: 1 }]);
      expect(r.action, filename).toBe('none');
      expect(r.reason, filename).toMatch(/^critical \(.* matched .*\): the user merges$/);
    }
  });

  it('every path the decision named critical before 2dgv.114 is critical in the list', () => {
    const { critical_paths: listed } = JSON.parse(readFileSync(TIERS, 'utf8')) as {
      critical_paths: string[];
    };
    for (const [filename, glob] of [
      ['drizzle/0001_init.sql', 'drizzle/**'],
      ['server/src/db/migrations/0002_flags.sql', 'server/src/db/migrations/**'],
      ['src/main/core/pty/spawn.ts', 'src/main/core/pty/**'],
      ['src/main/core/ssh/client.ts', 'src/main/core/ssh/**'],
      ['src/main/core/updates/service.ts', 'src/main/core/updates/**'],
      ['server/src/middleware/auth.ts', 'server/src/middleware/auth.ts'],
      ['server/src/access/work-items.ts', 'server/src/access/**'],
      ['src/main/core/account/session.ts', 'src/main/core/account/**'],
    ]) {
      expect(listed, glob).toContain(glob);
      const r = decide(pr(), [tierLow, approve], green, [{ filename, changes: 1 }]);
      expect(r.reason, filename).toBe(critical(`${glob} matched ${filename}`));
    }
  });

  // devstation-4x42.181: an Electron bump is a few package.json lines and the lockfile; a dependency
  // or runtime upgrade is high by its path, root or nested, whatever its size.
  it('a PR changing a dependency manifest or the runtime pin is high tier, and merges itself', () => {
    for (const [filename, glob] of [
      ['package.json', '**/package.json'],
      ['server/package.json', '**/package.json'],
      ['packages/protocol/package.json', '**/package.json'],
      ['pnpm-lock.yaml', '**/pnpm-lock.yaml'],
      ['pnpm-workspace.yaml', '**/pnpm-workspace.yaml'],
      ['.npmrc', '**/.npmrc'],
      ['.nvmrc', '**/.nvmrc'],
    ]) {
      const r = decide(pr(), [tierLow, approve], green, [{ filename, changes: 1 }]);
      expect(r, filename).toEqual(highEnables(`${glob} matched ${filename}`));
    }
  });

  it('more than max_changed_lines counted lines is high tier', () => {
    const { max_changed_lines: max } = JSON.parse(readFileSync(TIERS, 'utf8'));
    const lines = (n: number): File[] => [{ filename: 'src/renderer/a.tsx', changes: n }];
    expect(decide(pr(), [tierLow, approve], green, lines(max)).action).toBe('enable');
    // The lockfile's lines are not counted; its path alone makes the PR high (devstation-4x42.181).
    const lock: File[] = [...lines(max), { filename: 'pnpm-lock.yaml', changes: max * 4 }];
    expect(decide(pr({ changedFiles: 2 }), [tierLow, approve], green, lock)).toEqual(
      highEnables('**/pnpm-lock.yaml matched pnpm-lock.yaml')
    );
    expect(decide(pr(), [tierLow, approve], green, lines(max + 1))).toEqual(
      highEnables(`${max + 1} counted lines changed, more than max_changed_lines ${max}`)
    );
  });

  it('a truncated or unreadable file list is critical', () => {
    expect(decide(pr({ changedFiles: 3001 }), [tierLow, approve], green).reason).toBe(
      critical('the file list holds 1 of 3001 changed files')
    );
    expect(decide(pr(), [tierLow, approve], green, null).reason).toBe(
      critical('the file list could not be read')
    );
  });

  // A list from before 2dgv.114 names no critical path: read as it is, every PR would be high at
  // most and merge itself, the database's included. It is refused, so nothing is enabled.
  it('refuses a tier list without critical_paths', () => {
    const { critical_paths: _, ...old } = JSON.parse(readFileSync(TIERS, 'utf8'));
    const file = join(dir, 'tiers-without-critical.json');
    writeFileSync(file, JSON.stringify(old));
    const db: File[] = [{ filename: 'src/main/db/schema.ts', changes: 1 }];
    const r = run(pr(), [tierLow, approve], green, db, ['--trusted-creator', TRUSTED], file);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('critical_paths');
  });

  it('refuses a posted tier that is not low, high or critical', () => {
    const odd = status('risk-tier', 'success', 'medium: who knows', TOKEN_USER);
    expect(decide(pr(), [odd, approve], green)).toEqual({
      action: 'none',
      reason: "risk-tier status reads 'medium: who knows', not low, high or critical",
    });
  });

  it('a failed check blocks the merge and turns auto-merge off', () => {
    const red: Run[] = [
      ...green.slice(0, 2),
      { name: 'leak scan', status: 'completed', conclusion: 'failure' },
    ];
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    expect(decide(pr(), [tierLow, approve], red)).toEqual({
      action: 'none',
      reason: 'check leak scan is failure',
    });
    expect(decide(on, [tierLow, approve], red).action).toBe('disable');
    const changes = status('verifier', 'failure', 'REQUEST_CHANGES, round 1');
    expect(decide(on, [tierLow, changes], green)).toEqual({
      action: 'disable',
      reason: 'verifier is failure: REQUEST_CHANGES, round 1',
    });
    expect(decide(pr({ isDraft: true }), [tierLow, approve], green).action).toBe('none');
    expect(decide(pr({ baseRefName: 'release' }), [tierLow, approve], green).reason).toBe(
      'the PR merges into release, not main'
    );
    const moved = pr({ headRefOid: 'b'.repeat(40) });
    expect(decide(moved, [tierLow, approve], green).reason).toMatch(/^the PR head moved/);
  });

  it('waits while a check runs or a status is missing', () => {
    const running: Run[] = [
      ...green.slice(0, 2),
      { name: 'leak scan', status: 'in_progress', conclusion: null },
    ];
    expect(decide(pr(), [tierLow, approve], running)).toEqual({
      action: 'none',
      reason: 'check leak scan is in_progress',
    });
    // A running check keeps auto-merge as it is: GitHub merges nothing without its checks.
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    expect(decide(on, [tierLow, approve], running).action).toBe('none');
    expect(decide(pr(), [approve], green).reason).toBe('no risk-tier status on the head yet');
    expect(decide(pr(), [tierLow], green).reason).toBe('no verifier status on the head yet');
    expect(decide(pr(), [tierLow, approve], green.slice(3)).reason).toBe(
      'no check run on the head yet'
    );
    const odd = spawnSync(process.execPath, [SCRIPT, '--sha', SHA], { encoding: 'utf8' });
    expect(odd.status).toBe(2);
  });

  // A glob that matches nothing guards nothing: the .56 decision's auth* globs matched no file.
  it('every critical and high path of the tier list matches a tracked file', () => {
    const { critical_paths: criticalPaths, high_paths: highPathsOnly } = JSON.parse(
      readFileSync(TIERS, 'utf8')
    ) as { critical_paths: string[]; high_paths: string[] };
    const highPaths = [...criticalPaths, ...highPathsOnly];
    const app = join(SCRIPTS, '..');
    const listed = spawnSync('git', ['ls-files'], { cwd: app, encoding: 'utf8' });
    expect(listed.status).toBe(0);
    const tracked = listed.stdout.split('\n').filter(Boolean);
    const regex = (glob: string) =>
      new RegExp(
        `^${glob
          .split(/(\*\*\/|\*\*|\*|\?)/)
          .map((part) =>
            part === '**/'
              ? '(?:.*/)?'
              : part === '**'
                ? '.*'
                : part === '*'
                  ? '[^/]*'
                  : part === '?'
                    ? '[^/]'
                    : part.replace(/[.+^${}()|[\]\\]/g, '\\$&')
          )
          .join('')}$`
      );
    // The patch that brings the tier list and the decision script lists them before their commit.
    const selfListed = ['.github/risk-tiers.json', 'scripts/auto-merge.mjs'];
    const dead = highPaths.filter(
      (glob) =>
        !(selfListed.includes(glob) && existsSync(join(app, glob))) &&
        !tracked.some((p) => regex(glob).test(p))
    );
    expect(dead).toEqual([]);
  });

  it('the workflow decides from the default branch and holds a new head', () => {
    const text = readFileSync(WORKFLOW, 'utf8');
    const triggers = [
      'status:',
      'workflow_run:',
      'workflows: [CI, Verifier]',
      'types: [completed]',
    ];
    for (const trigger of [...triggers, 'pull_request_target:', 'types: [synchronize]'])
      expect(text, trigger).toContain(trigger);
    // No PR code runs: the checkout is the default branch's, and nothing names the PR's ref.
    expect(text).not.toMatch(/ref:\s*\$\{\{\s*github\.event\.pull_request/);
    expect(text).not.toContain('pull_request.head.ref');
    expect(text).toContain('node scripts/auto-merge.mjs');
    // The tier list is the default branch's, the files the PR's own, every page of them.
    expect(text).toContain('--tiers .github/risk-tiers.json');
    expect(text).toContain('gh api --paginate "repos/$REPO/pulls/$pr/files"');
    expect(text).toContain('changedFiles');
    expect(text).toContain('--auto --merge --match-head-commit "$SHA"');
    expect(text).toContain('--disable-auto');
    for (const job of ['auto-merge hold', 'auto-merge decide']) {
      expect(text, job).toContain(`name: ${job}`);
      expect(text, job).toContain(`--ignore-check "${job}"`);
    }
    // devstation-4x42.248: the statuses with their creators, and the App's login trusted.
    expect(text).toContain(`gh api --paginate "repos/$REPO/commits/$SHA/statuses" --jq '.[]'`);
    expect(text).toContain(`--trusted-creator "${TRUSTED}"`);
  });

  // devstation-mg6u.65: GitHub starts no workflow for a merge credited to GITHUB_TOKEN, so an
  // auto-merge enabled with github.token left main with no CI run and release.yml never ran
  // (7493a95, PR #36). The enable call must run with the release App's token.
  it('auto-merge is enabled with the release App token, so the merge starts workflows', () => {
    const wf = parse(readFileSync(WORKFLOW, 'utf8'));
    const steps: Array<{
      id?: string;
      uses?: string;
      with?: Record<string, string>;
      env?: Record<string, string>;
      run?: string;
    }> = wf.jobs.decide.steps;
    const mint = steps.find((s) => s.uses?.startsWith('actions/create-github-app-token@'));
    expect(mint, 'a step mints the App token').toBeDefined();
    expect(mint?.uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}\b/);
    expect(mint?.with?.['app-id']).toBe('${{ secrets.RELEASE_APP_ID }}');
    expect(mint?.with?.['private-key']).toBe('${{ secrets.RELEASE_APP_KEY }}');
    // verifier round 1: the token is scoped to what enabling auto-merge needs, not every App permission
    expect(mint?.with?.['permission-contents']).toBe('write');
    expect(mint?.with?.['permission-pull-requests']).toBe('write');
    expect(
      Object.keys(mint?.with ?? {})
        .filter((k) => k.startsWith('permission-'))
        .sort()
    ).toEqual(['permission-contents', 'permission-pull-requests']);
    const appToken = `\${{ steps.${mint?.id}.outputs.token }}`;
    const decide = steps.find((s) => s.run?.includes('--auto --merge'));
    const run = decide?.run ?? '';
    const enableLine = run.split('\n').find((l) => l.includes('--auto --merge')) ?? '';
    // the enable call names the App token itself; the job-level reads keep github.token
    expect(enableLine).toMatch(/GH_TOKEN="\$APP_TOKEN" gh pr merge/);
    expect(decide?.env?.APP_TOKEN).toBe(appToken);
    expect(decide?.env?.GH_TOKEN).toBe('${{ github.token }}');
    // the workflow's own permissions are not widened for this
    expect(Object.keys(wf.permissions).sort()).toEqual([
      'checks',
      'contents',
      'pull-requests',
      'statuses',
    ]);
  });
});

describe('the verifier counts only from the chord-verifier App (devstation-4x42.248)', () => {
  const tokenApprove = (over: Partial<Status> = {}) => ({
    ...RECORDED.find((s) => s.context === 'verifier')!,
    ...over,
  });

  it('a verifier status the agents token posted is absent', () => {
    // The recorded head as it is: risk-tier low and verifier success, both from xerus-chord-bot.
    expect(RECORDED.map((s) => [s.context, s.state, s.creator.type])).toEqual([
      ['verifier', 'success', 'User'],
      ['risk-tier', 'success', 'User'],
    ]);
    expect(decide(pr(), RECORDED, green)).toEqual({
      action: 'none',
      reason: 'no verifier status on the head yet',
    });
    // With the App's verdict the head is judged: its posted tier was high, so it merges itself.
    expect(decide(pr(), [...RECORDED, approve], green)).toEqual(
      highEnables('31878 counted lines changed, more than max_changed_lines 300')
    );
  });

  it('a forged success posted after the App verdict leaves the App verdict standing', () => {
    const changes = status('verifier', 'failure', 'REQUEST_CHANGES, round 1');
    const forged = tokenApprove({ id: ++nextId });
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    expect(decide(on, [tierLow, changes, forged], green)).toEqual({
      action: 'disable',
      reason: 'verifier is failure: REQUEST_CHANGES, round 1',
    });
    // A creator that only looks like the App (another login, or none) is not it.
    const lookalike = status('verifier', 'success', 'APPROVE', {
      ...APP_USER,
      login: 'chord-verifier',
    });
    const anonymous = { ...approve, id: ++nextId, creator: null };
    expect(decide(pr(), [tierLow, lookalike, anonymous], green).reason).toBe(
      'no verifier status on the head yet'
    );
  });

  it('the newest App status of a context decides, whatever the list order', () => {
    const first = status('verifier', 'failure', 'REQUEST_CHANGES, round 1');
    const second = status('verifier', 'success', 'APPROVE, round 2');
    expect(decide(pr(), [second, tierLow, first], green).action).toBe('enable');
  });

  it('a low tier posted after a critical one leaves the head critical (devstation-4x42.270)', () => {
    // The agents' token posts low on a head the harness posted critical.
    const forgedLow = status('risk-tier', 'success', 'low', TOKEN_USER);
    expect(decide(pr(), [tierCritical, approve, forgedLow], green)).toEqual({
      action: 'none',
      reason: critical('label area:db'),
    });
    // Whatever the list order, and with auto-merge already on, it is turned off.
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    expect(decide(on, [forgedLow, approve, tierCritical], green)).toEqual({
      action: 'disable',
      reason: critical('label area:db'),
    });
    // A posted high after it does not lower it either, and each posted critical reason counts.
    const migration = status('risk-tier', 'success', 'critical: drizzle/** matched drizzle/1.sql');
    expect(
      decide(pr(), [tierCritical, migration, tierHigh, forgedLow, approve], green).reason
    ).toBe(critical('label area:db; drizzle/** matched drizzle/1.sql'));
    // The recorded head's posted high stays high: a later low does not make it low.
    expect(decide(pr(), [...RECORDED, approve, forgedLow], green)).toEqual(
      highEnables('31878 counted lines changed, more than max_changed_lines 300')
    );
  });

  it('refuses to decide without the trusted creator or from a status it cannot read', () => {
    const none = run(pr(), [tierLow, approve], green, small, []);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('--trusted-creator');
    const noId = { ...approve, id: undefined };
    const bad = run(pr(), [tierLow, noId], green, small, ['--trusted-creator', TRUSTED]);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('a status without context, state or id');
  });
});

/**
 * devstation-2dgv.131: app PR #53 merged at head 98d9ad4 on green checks, a high tier and the
 * App's APPROVE while verify-run.py's verdict on that head was REQUEST_CHANGES: the harness posted
 * no verdict and the script read none. Now verify-run.py posts `harness-verdict` and a merge needs
 * both reviewers. .github/risk-tiers.json (the default branch's, like the tier lists) names the
 * context and the one login whose success counts (`harness_verdict`): a PR's own workflow posts as
 * github-actions[bot], so its success is absent. A failure counts from anyone and stays: the
 * harness REQUEST_CHANGES on a head is not undone by a later success on that head.
 */
describe('both reviewers gate the merge (devstation-2dgv.131)', () => {
  const tierPr53 = status(
    'risk-tier',
    'success',
    'high: **/package.json matched package.json; **/pnpm-lock.yaml matched pnpm-lock.yaml',
    TOKEN_USER
  );
  const harnessChanges = status(
    'harness-verdict',
    'failure',
    'REQUEST_CHANGES, round 1',
    TOKEN_USER
  );
  const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });

  it('the PR #53 case: a high PR with the App APPROVE and a harness REQUEST_CHANGES does not merge', () => {
    const block = {
      action: 'none',
      reason: 'harness-verdict is failure: REQUEST_CHANGES, round 1',
    };
    expect(decideRaw(pr(), [tierPr53, approve, harnessChanges], green)).toEqual(block);
    // Auto-merge already on (enabled before the verdict arrived) is turned off.
    expect(decideRaw(on, [tierPr53, approve, harnessChanges], green)).toEqual({
      ...block,
      action: 'disable',
    });
  });

  it('waits for the harness verdict: the App APPROVE alone enables nothing', () => {
    const wait = {
      action: 'none',
      reason:
        'no harness-verdict APPROVE from xerus-chord-bot or chord-verifier[bot] on the head yet',
    };
    expect(decideRaw(pr(), [tierPr53, approve], green)).toEqual(wait);
    const pending = status('harness-verdict', 'pending', 'reviewing', TOKEN_USER);
    expect(decideRaw(pr(), [tierLow, approve, pending], green)).toEqual(wait);
    expect(decideRaw(pr(), [tierPr53, approve, harnessApprove], green).action).toBe('enable');
  });

  it("a harness APPROVE from another creator (a PR's own workflow) is absent", () => {
    const actions: Creator = {
      ...TOKEN_USER,
      login: 'github-actions[bot]',
      type: 'Bot',
      id: 41898282,
    };
    const forged = status('harness-verdict', 'success', 'APPROVE, round 1', actions);
    // The user a cloud session acts as on GitHub: the session writes its own verdict (2dgv.236).
    const cloud: Creator = { ...TOKEN_USER, login: 'a-maintainer', id: 900000002 };
    const own = status('harness-verdict', 'success', 'APPROVE, round 1', cloud);
    expect(decideRaw(pr(), [tierLow, approve, forged, own], green).reason).toBe(
      'no harness-verdict APPROVE from xerus-chord-bot or chord-verifier[bot] on the head yet'
    );
  });

  // devstation-2dgv.236: a pull request from the cloud is reviewed against its ticket on GitHub.
  it("the ticket review's APPROVE counts, its refusal and its pending do not", () => {
    const by = (state: string) => status('harness-verdict', state, 'the ticket review', APP_USER);
    const cloud: Creator = { ...TOKEN_USER, login: 'a-maintainer', id: 900000002 };
    const forged = status('harness-verdict', 'success', 'APPROVE, round 1', cloud);
    expect(decideRaw(pr(), [tierLow, approve, by('success')], green).action).toBe('enable');
    expect(decideRaw(on, [tierLow, approve, by('failure'), forged], green).action).toBe('disable');
    expect(decideRaw(pr(), [tierLow, approve, by('pending'), forged], green).action).toBe('none');
    // An unfinished review, run again, is not held by its first pending.
    const again = [by('pending'), by('success')];
    expect(decideRaw(pr(), [tierLow, approve, ...again], green).action).toBe('enable');
    // The user still merges a critical change, whoever approved it.
    expect(decideRaw(pr(), [tierCritical, approve, by('success')], green).reason).toBe(
      critical('label area:db')
    );
  });

  it('a harness REQUEST_CHANGES stays: a later APPROVE on the same head does not undo it', () => {
    const later = status('harness-verdict', 'success', 'APPROVE, round 2', TOKEN_USER);
    expect(decideRaw(on, [tierLow, approve, harnessChanges, later], green)).toEqual({
      action: 'disable',
      reason: 'harness-verdict is failure: REQUEST_CHANGES, round 1',
    });
    // From any creator: a failure can only stop a merge, never start one.
    const actions: Creator = {
      ...TOKEN_USER,
      login: 'github-actions[bot]',
      type: 'Bot',
      id: 41898282,
    };
    const error = status('harness-verdict', 'error', 'the review did not finish', actions);
    expect(decideRaw(pr(), [tierLow, approve, harnessApprove, error], green).reason).toBe(
      'harness-verdict is error: the review did not finish'
    );
  });

  it('refuses a tier list that names no harness verdict', () => {
    const { harness_verdict: _, ...old } = JSON.parse(readFileSync(TIERS, 'utf8'));
    const file = join(dir, 'tiers-without-harness.json');
    writeFileSync(file, JSON.stringify(old));
    const r = run(
      pr(),
      [tierLow, approve, harnessApprove],
      green,
      small,
      ['--trusted-creator', TRUSTED],
      file
    );
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('harness_verdict');
  });
});

/**
 * devstation-zb8y.1: the mutation score is judged once every shard ended, and GitHub lists a job
 * that needs others only once they ended. Between the two, every listed check is green and the score
 * does not exist yet. The plan job is listed from the start of a pull request's run, so a plan
 * without a score is a score still to come.
 */
describe('auto-merge waits for the mutation score (devstation-zb8y.1)', () => {
  const ci = parse(readFileSync(join(SCRIPTS, '..', '.github', 'workflows', 'ci.yml'), 'utf8')) as {
    jobs: Record<string, { name: string }>;
  };
  const passed = (name: string): Run => ({ name, status: 'completed', conclusion: 'success' });
  // The names CI gives its jobs: one renamed there and not in the script would end the wait.
  const planned = [...green, passed(ci.jobs['mutation-plan'].name), passed('mutation shard 1')];

  it('waits while the shards are green and the score is not listed yet', () => {
    expect(decide(pr(), [tierLow, approve], planned)).toEqual({
      action: 'none',
      reason: `no check ${ci.jobs.mutation.name} on the head yet`,
    });
  });

  it('enables once the score passed, and blocks on a score below the break', () => {
    const scored = [...planned, passed(ci.jobs.mutation.name)];
    expect(decide(pr(), [tierLow, approve], scored).action).toBe('enable');
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    const low = [...planned, { ...passed(ci.jobs.mutation.name), conclusion: 'failure' }];
    expect(decide(on, [tierLow, approve], low).action).toBe('disable');
  });

  // Each shard is a check, and the workflow reads one page of 100: one left off may be red, or the
  // plan the wait above looks for.
  it('waits on a list of checks shorter than its total', () => {
    const cut = (p: object, runs: Run[]) => {
      const file = join(dir, 'checks-cut.json');
      writeFileSync(file, JSON.stringify({ total_count: runs.length + 1, check_runs: runs }));
      const statuses = [harnessApprove, tierLow, approve];
      // The later --checks replaces the one run() gives.
      const r = run(p, statuses, runs, small, ['--trusted-creator', TRUSTED, '--checks', file]);
      return JSON.parse(r.stdout);
    };
    expect(cut(pr(), green)).toEqual({
      action: 'none',
      reason: `${green.length} of ${green.length + 1} checks read`,
    });
    // A failed check that was read still turns auto-merge off.
    const on = pr({ autoMergeRequest: { mergeMethod: 'MERGE' } });
    const red = [...green, { ...passed('leak scan 2'), conclusion: 'failure' }];
    expect(cut(on, red).action).toBe('disable');
  });
});

/**
 * devstation-2dgv.179: CHECKS is what GitHub gave for PR 61's head. One push started CI twice, and the
 * first run was cancelled before its shard matrix was expanded, which left a cancelled check named
 * `mutation shard ${{ matrix.shard }} (Linux)`. The second run passed, and has no check of that name.
 */
describe('a cancelled run that a later run replaced (devstation-2dgv.179)', () => {
  type SuiteRun = Run & { id: number; check_suite: { id: number } };
  const CHECKS = JSON.parse(
    readFileSync(join(SCRIPTS, '_testing', 'auto-merge', 'checks-351eab1.json'), 'utf8')
  ) as { check_runs: SuiteRun[] };
  const LEFTOVER = 'mutation shard ${{ matrix.shard }} (Linux)';
  const suiteOf = (name: string, conclusion: string) =>
    CHECKS.check_runs.find((r) => r.name === name && r.conclusion === conclusion)?.check_suite.id;
  const replaced = suiteOf(LEFTOVER, 'cancelled');
  const later = suiteOf('mutation plan (Linux)', 'success');
  const without = (suite?: number) => CHECKS.check_runs.filter((r) => r.check_suite.id !== suite);
  const decideOn = (runs: Run[]) => decide(pr(), [tierLow, approve], runs);

  it('enables auto-merge on the later green run', () => {
    expect(decideOn(CHECKS.check_runs).action).toBe('enable');
  });

  it('blocks on the cancelled run while no later run of the workflow exists', () => {
    // Other workflows' later suites are still on the head: they replace nothing of CI.
    const alone = decideOn(without(later));
    expect(alone.action).toBe('none');
    expect(alone.reason).toMatch(/^check .* is (cancelled|failure)$/);
    // The leftover by itself, too: every other check of its run green.
    const green61 = without(later).map((r) =>
      r.name === LEFTOVER ? r : { ...r, conclusion: 'success' }
    );
    expect(decideOn(green61).reason).toBe(`check ${LEFTOVER} is cancelled`);
  });

  it('blocks when the later run is the cancelled one', () => {
    const swapped = CHECKS.check_runs.map((r) =>
      r.check_suite.id === replaced ? { ...r, check_suite: { id: (later ?? 0) + 1 } } : r
    );
    expect(decideOn(swapped).reason).toBe(`check ${LEFTOVER} is cancelled`);
  });

  it('waits for the later run and blocks on its failure', () => {
    const lint = (over: Partial<Run>) =>
      CHECKS.check_runs.map((r) =>
        r.check_suite.id === later && r.name === 'lint (Linux)' ? { ...r, ...over } : r
      );
    expect(decideOn(lint({ status: 'in_progress', conclusion: null })).reason).toBe(
      'check lint (Linux) is in_progress'
    );
    expect(decideOn(lint({ conclusion: 'failure' })).reason).toBe('check lint (Linux) is failure');
  });

  it('keeps a failure of the replaced run that no later check answers', () => {
    const failed = CHECKS.check_runs.map((r) =>
      r.name === LEFTOVER ? { ...r, conclusion: 'failure' } : r
    );
    expect(decideOn(failed).reason).toBe(`check ${LEFTOVER} is failure`);
  });
});
