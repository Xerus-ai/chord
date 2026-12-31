#!/usr/bin/env node
// The `harness-verdict` status of the ticket review on GitHub (devstation-2dgv.236), as the step outputs
// `state=` and `description=`. Its one source is the answer of the review this workflow ran: a cloud
// session writes the harness's own verdict file itself, so no file of the pull request is read here.
//
//   node ticket-verdict.mjs <answer> --ticket <file> --public <file> [--public <file>]
//
// The rule is the harness's (review_rounds.py verdict_of): a finding that is not a P2 or P3 refuses, and
// so does a refusal that names none; else it is an APPROVE. An answer that is missing or has no verdict
// line is `pending`: it never merges, and unlike `error` it does not hold the head for good, so the job
// can run again. The repository is public and the ticket is not: a finding that repeats WORDS words in a
// row of the ticket, which the --public files do not hold, is withheld, and no other part of the answer
// is shown. The filtered verdict goes to $GITHUB_STEP_SUMMARY and $RUNNER_TEMP/ticket-review.json.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseVerdict } from './verifier-verdict.mjs';

const SEVERITIES = ['P1', 'P2', 'P3'];
const MINOR = ['P2', 'P3'];
const WORDS = 8;
const WITHHELD = '(withheld: it quotes the ticket)';

function fail(message) {
  process.stderr.write(`ticket-verdict: ${message}\n`);
  process.exit(2);
}

/** Every run of WORDS words of a text, without case, spacing or punctuation. */
function runsOf(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const runs = new Set();
  for (let i = 0; i + WORDS <= words.length; i++) runs.add(words.slice(i, i + WORDS).join(' '));
  return runs;
}

/** A finding with a known severity, and its text only when it repeats no private run. */
function filtered(finding, isPrivate) {
  const text = (value) => {
    const s = typeof value === 'string' ? value : '';
    return [...runsOf(s)].some(isPrivate) ? WITHHELD : s;
  };
  return {
    severity: SEVERITIES.includes(finding?.severity) ? finding.severity : 'unrated',
    file: text(finding?.file),
    line: Number.isInteger(finding?.line) ? finding.line : null,
    issue: text(finding?.issue),
  };
}

function judge(verdict, findings) {
  if (!verdict) return { state: 'pending', description: 'the ticket review gave no verdict' };
  const holds =
    findings.some((f) => !MINOR.includes(f.severity)) ||
    (verdict !== 'APPROVE' && findings.length === 0);
  const counts = [...SEVERITIES, 'unrated']
    .map((s) => [findings.filter((f) => f.severity === s).length, s])
    .filter(([n]) => n > 0)
    .map(([n, s]) => `${n} ${s}`)
    .join(', ');
  const word = holds ? 'REQUEST_CHANGES' : 'APPROVE';
  return {
    state: holds ? 'failure' : 'success',
    description: `${word}${counts && ` with ${counts}`} (ticket review on GitHub)`,
  };
}

/** The findings as an indented block: Markdown shows it as text. */
function summaryOf({ state, description }, findings) {
  const lines = findings.map((f) => `[${f.severity}] ${f.file}:${f.line ?? '?'} ${f.issue}`);
  const block = [description, ...lines].map((l) => `    ${l.replace(/\s+/g, ' ')}`).join('\n');
  return `## ticket review: ${state}\n\n${block}\n`;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { ticket: { type: 'string' }, public: { type: 'string', multiple: true } },
  });
  const { GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: temp } = process.env;
  if (positionals.length !== 1 || !values.ticket || !values.public)
    fail('usage: ticket-verdict.mjs <answer> --ticket <file> --public <file>');
  if (!summary || !temp) fail('GITHUB_STEP_SUMMARY and RUNNER_TEMP must be set');
  const ticket = runsOf(readFileSync(values.ticket, 'utf8'));
  const open = new Set(values.public.flatMap((f) => [...runsOf(readFileSync(f, 'utf8'))]));
  const answer = existsSync(positionals[0]) ? readFileSync(positionals[0], 'utf8') : '';
  const parsed = parseVerdict(answer);
  const findings = (parsed?.findings ?? []).map((f) =>
    filtered(f, (run) => ticket.has(run) && !open.has(run))
  );
  const status = judge(parsed?.verdict, findings);
  writeFileSync(
    join(temp, 'ticket-review.json'),
    `${JSON.stringify({ ...status, verdict: parsed?.verdict ?? null, findings }, null, 2)}\n`
  );
  appendFileSync(summary, summaryOf(status, findings));
  process.stdout.write(`state=${status.state}\ndescription=${status.description}\n`);
}

main();
