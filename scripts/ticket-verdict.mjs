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
// can run again. The repository is public and the ticket is not: a finding is withheld when its file and
// text together repeat WORDS words in a row of the ticket, or a whole shorter line of it (most titles),
// which the --public files do not hold; a file is named only when they hold it. No other part of the
// answer is shown. A paraphrase passes: the reviewer is told not to write one. The filtered verdict goes to $GITHUB_STEP_SUMMARY and $RUNNER_TEMP/ticket-review.json.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseVerdict } from './verifier-verdict.mjs';

const SEVERITIES = ['P1', 'P2', 'P3'];
const MINOR = ['P2', 'P3'];
const WORDS = 8;
const MIN_LINE_WORDS = 3; // a shorter line is a word or two anyone may write
const WITHHELD = '(withheld: it quotes the ticket)';

function fail(message) {
  process.stderr.write(`ticket-verdict: ${message}\n`);
  process.exit(2);
}

/** The words of a text without case, spacing or punctuation. */
const wordsOf = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Those words with a space around each, so that includes() finds whole words only. */
const spaced = (text) => ` ${wordsOf(text).join(' ')} `;

/** What of the ticket may not be shown: its runs of WORDS words and its shorter lines, less what is public. */
function privateParts(ticket, open) {
  const words = wordsOf(ticket);
  const parts = new Set();
  for (let i = 0; i + WORDS <= words.length; i++) parts.add(words.slice(i, i + WORDS).join(' '));
  for (const line of ticket.split('\n').map(wordsOf))
    if (line.length >= MIN_LINE_WORDS && line.length < WORDS) parts.add(line.join(' '));
  const known = spaced(open);
  return [...parts].map((p) => ` ${p} `).filter((p) => !known.includes(p));
}

/** A finding with a known severity, a file the pull request names, and its text when it quotes nothing. */
function filtered(finding, hidden, open) {
  const string = (value) => (typeof value === 'string' ? value : '');
  const [file, issue] = [string(finding?.file), string(finding?.issue)];
  const said = spaced(`${file} ${issue}`);
  return {
    severity: SEVERITIES.includes(finding?.severity) ? finding.severity : 'unrated',
    file: file && open.includes(file) ? file : '(a file the pull request does not name)',
    line: Number.isInteger(finding?.line) ? finding.line : null,
    issue: hidden.some((p) => said.includes(p)) ? WITHHELD : issue,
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
  const open = values.public.map((f) => readFileSync(f, 'utf8')).join('\n');
  const hidden = privateParts(readFileSync(values.ticket, 'utf8'), open);
  const answer = existsSync(positionals[0]) ? readFileSync(positionals[0], 'utf8') : '';
  const parsed = parseVerdict(answer);
  const findings = (parsed?.findings ?? []).map((f) => filtered(f, hidden, open));
  const status = judge(parsed?.verdict, findings);
  writeFileSync(
    join(temp, 'ticket-review.json'),
    `${JSON.stringify({ ...status, verdict: parsed?.verdict ?? null, findings }, null, 2)}\n`
  );
  appendFileSync(summary, summaryOf(status, findings));
  process.stdout.write(`state=${status.state}\ndescription=${status.description}\n`);
}

main();
