import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// devstation-4x42.265: verifier.yml posts the required `verifier` status as the chord-verifier App.
// Its safety is in the workflow text (which tree runs, which secrets reach which step), so the text
// is what these assertions hold.
const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = join(app, '.github', 'workflows', 'verifier.yml');
const text = readFileSync(WORKFLOW, 'utf8');

function step(name: string): string {
  const start = text.indexOf(`- name: ${name}`);
  expect(start, name).toBeGreaterThan(-1);
  const next = text.indexOf('\n      - ', start + 1);
  return next === -1 ? text.slice(start) : text.slice(start, next);
}

describe('the verifier workflow (devstation-4x42.265)', () => {
  it('runs main’s definition and reaches its secrets only through the main-only environment', () => {
    expect(text).toMatch(/^on:\n {2}pull_request_target:/m);
    expect(text).not.toMatch(/^\s+pull_request:/m);
    expect(text.match(/^ {4}environment: verifier$/gm)).toHaveLength(4);
    // A fork's PR is never reviewed with the secrets.
    expect(text).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    // Nor is a PR into another branch: its statuses would count after a retarget to main (2dgv.236).
    const toMain =
      'github.event.pull_request.base.ref == github.event.repository.default_branch &&';
    expect(text.split(toMain)).toHaveLength(3);
    // The workflow's checkout is main's; the PR head is fetched by sha into its own folder.
    expect(text).not.toMatch(/ref:\s*\$\{\{\s*github\.event\.pull_request/);
    expect(text).not.toContain('pull_request.head.ref');
  });

  it('installs the CLI before the PR head is on disk, with no secret in the step', () => {
    const install = step('Install the Claude CLI');
    expect(install).toContain('working-directory: ${{ runner.temp }}');
    expect(install).toContain('npm install -g @anthropic-ai/claude-code@');
    expect(install).not.toContain('secrets.');
    expect(text.indexOf('- name: Install the Claude CLI')).toBeLessThan(
      text.indexOf('git init -q pr')
    );
    // Once in each of the two review jobs.
    expect(text.match(/npm install/g)).toHaveLength(2);
  });

  it('reviews the diff of the head it posts on, never running the PR’s files', () => {
    const fetch = step('The PR head as files to read, and its diff as data');
    expect(fetch).toContain('core.hooksPath=/dev/null');
    expect(fetch).toContain('compare/$BASE...$HEAD');
    expect(fetch).not.toContain('gh pr diff');
    expect(fetch).not.toContain('secrets.');
    const review = step("Review the diff (harness.json verifier.cmd's limits)");
    expect(review).toContain('--tools Read,Grep,Glob');
    expect(review).toContain('--setting-sources ""');
    expect(review).toContain('--strict-mcp-config');
    expect(review).toContain('--system-prompt "$(cat ../base/.github/verifier/system-prompt.md)"');
    expect(review).toContain(
      '--append-system-prompt "$(cat ../base/.github/verifier/ci-context.md)"'
    );
    expect(text).toContain('node base/scripts/verifier-verdict.mjs');
  });

  it('posts as the App, and error when the review gave no verdict', () => {
    const post = text.slice(text.indexOf('  post:'), text.indexOf('  ticket-review:'));
    expect(post).toContain('actions/create-github-app-token@');
    expect(post).toContain('permission-statuses: write');
    expect(post).toContain('GH_TOKEN: ${{ steps.app.outputs.token }}');
    expect(post).toContain("STATE: ${{ needs.review.outputs.state || 'error' }}");
    expect(post).toContain('context=verifier');
    expect(post).toContain('HEAD: ${{ github.event.pull_request.head.sha }}');
  });

  it('uploads the verdict JSON as the artifact verifier-verdict, the verdict step unchanged (4x42.292)', () => {
    // A permit never changes a run: step of a pull_request_target workflow, so the script writes
    // the job summary and the JSON itself and the workflow only uploads it.
    expect(step('The verdict')).toContain(
      'run: node base/scripts/verifier-verdict.mjs "$RUNNER_TEMP/review.txt" >> "$GITHUB_OUTPUT"'
    );
    const upload = step('Keep the verdict and its findings');
    expect(upload).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40} /);
    expect(upload).toContain('if: always()');
    expect(upload).toContain('name: verifier-verdict');
    expect(upload).toContain('path: ${{ runner.temp }}/verifier-verdict.json');
    expect(upload).not.toContain('run:');
    const at = text.indexOf('- name: Keep the verdict and its findings');
    expect(text.indexOf('- name: The verdict')).toBeLessThan(at);
    expect(at).toBeLessThan(text.indexOf('  post:'));
  });
});

// devstation-2dgv.236: the second review reads the private ticket, in a public repository's log.
describe('the ticket review (devstation-2dgv.236)', () => {
  type Step = { name?: string; uses?: string; run?: string; with?: Record<string, string> };
  type Job = { if: string; environment: string; needs?: string; steps: Step[] };
  const { jobs } = parse(text) as { jobs: Record<string, Job> };
  const review = jobs['ticket-review'];
  const post = jobs['ticket-post'];
  const runs = review.steps.map((s) => s.run ?? '').join('\n');

  it('runs for a same-repository pull request the harness login did not open', () => {
    expect(review.if).toContain('head.repo.full_name == github.repository');
    const tiers = JSON.parse(readFileSync(join(app, '.github', 'risk-tiers.json'), 'utf8'));
    expect(review.if).toContain(`pull_request.user.login != '${tiers.harness_verdict.creator}'`);
    expect([review.environment, post.environment]).toEqual(['verifier', 'verifier']);
  });

  it('reads the tickets with a token for them alone, and checks nothing of theirs out', () => {
    const token = review.steps.find((s) => s.uses?.startsWith('actions/create-github-app-token@'));
    const { 'permission-contents': contents, ...others } = token?.with ?? {};
    expect(contents).toBe('read');
    expect(Object.keys(others).filter((k) => k.startsWith('permission-'))).toEqual([]);
    expect(others.repositories?.trim()).toMatch(/^[a-z_]+$/);
    expect(runs).toMatch(/clone -q --bare --single-branch --branch beads-sync/);
    for (const type of ['force_push', 'branch_deletion', 'branch_creation'])
      expect(runs).toContain(type);
    const checkouts = review.steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkouts.map((s) => s.with?.repository)).toEqual([undefined]);
    for (const script of runs.match(/\bnode \S+/g) ?? []) expect(script).toMatch(/^node base\//);
  });

  it('sends no part of the ticket or the answer to the log, and uploads only the filtered verdict', () => {
    // The reviewer's input is one group written to a file; outside it no step prints either.
    const printed = runs.replace(/^ *\{\n[\s\S]*?^ *\} > "\$RUNNER_TEMP\/input\.md"$/m, '');
    expect(printed).not.toBe(runs);
    expect(printed).not.toMatch(/\b(cat|echo|tee|head|tail)\b.*(ticket\.md|review\.(txt|err))/);
    expect(runs).not.toMatch(/set -[a-z]*x/);
    const upload = review.steps.filter((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(upload.map((s) => s.with?.path)).toEqual(['${{ runner.temp }}/ticket-review.json']);
  });

  it("takes the tier from GitHub's list of the diff and main's tier list", () => {
    expect(runs).toContain('ticket-tier.mjs --tiers base/.github/risk-tiers.json');
    expect(runs).toContain('repos/$REPO/pulls/$PR/files');
  });

  it('lists the commits of the reviewed head', () => {
    expect(runs).toContain('compare/$BASE...$HEAD?per_page=100');
    expect(runs).not.toContain('pulls/$PR/commits');
  });

  it('posts the tier first, then the verdict, and pending when the review did not finish', () => {
    const run = post.steps.map((s) => s.run ?? '').join('\n');
    const steps = JSON.stringify(post.steps);
    expect(steps).toContain("needs.ticket-review.outputs.state || 'pending'");
    expect(run.indexOf('context=risk-tier')).toBeGreaterThan(-1);
    expect(run.indexOf('context=harness-verdict')).toBeGreaterThan(
      run.indexOf('context=risk-tier')
    );
  });
});

// The security review of 2026-12-31: the last status came while `ticket post` still ran, so auto-merge
// waited for that check and nothing asked it again.
it('auto-merge decides again once this workflow ended (devstation-2dgv.236)', () => {
  const merge = parse(
    readFileSync(join(app, '.github', 'workflows', 'auto-merge.yml'), 'utf8')
  ) as { on: { workflow_run: { workflows: string[] } } };
  expect(merge.on.workflow_run.workflows).toContain((parse(text) as { name: string }).name);
});
