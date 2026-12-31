#!/usr/bin/env node
// The tickets a pull request names, for the ticket review of verifier.yml (devstation-2dgv.236): each as
// it is now, then every published edit of it. A session can edit the ticket it is judged by, so an edit
// after the work started is marked and both sides are shown. The work started at the ticket's first
// in_progress or the pull request's first commit, whichever is earlier; a session sets both, which is why
// the edits before it are listed too.
//
//   node ticket-history.mjs --repo <bare clone> --ref <branch> --pr <json> --commits <jsonl>
//     --out <markdown> --labels <json>
// pr: {title}; commits: {message, authored} a line; labels: every label any version of them had, so a
// label removed on the way still counts for the tier. The clone is read with git, never checked out.
// The tickets are private and the log is public: nothing of a ticket is printed, only its name.
// Exit 2 when the title names no known ticket or something cannot be read.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const EXPORT = '.beads/issues.jsonl';
const SUBJECT_TICKET = /\(([a-z]+-[a-z0-9]+(?:\.[0-9]+)*)\)\s*$/;
// What the harness gives its own reviewer, and the labels, which decide the tier.
const FIELDS = ['title', 'description', 'acceptance_criteria', 'design', 'labels'];
const MAX_EXPORT_BYTES = 256 * 1024 * 1024;

function fail(message) {
  process.stderr.write(`ticket-history: ${message}\n`);
  process.exit(2);
}

function git(repo, ...args) {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: MAX_EXPORT_BYTES,
  });
  if (r.status !== 0) fail(`git ${args[0]} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout;
}

/** The ticket in the export of a commit, or undefined. */
function ticketAt(repo, commit, id) {
  for (const line of git(repo, 'show', `${commit}:${EXPORT}`).split('\n')) {
    if (!line.includes(`"${id}"`)) continue;
    let ticket;
    try {
      ticket = JSON.parse(line);
    } catch {
      fail(`a ticket in ${commit} is not JSON`); // the parser's own message would quote the ticket
    }
    if (ticket.id === id) return ticket;
  }
  return undefined;
}

/** [{ at, ticket }] of every published version of a ticket, oldest first; empty when there is none now. */
function versionsOf(repo, ref, id) {
  const pattern = `"id":"${id.replaceAll('.', '\\.')}"`;
  const log = git(repo, 'log', '--reverse', '--format=%H %ct', '-G', pattern, ref, '--', EXPORT);
  const versions = [];
  for (const line of log.split('\n').filter(Boolean)) {
    const [commit, seconds] = line.split(' ');
    const ticket = ticketAt(repo, commit, id);
    versions.push({ at: new Date(Number(seconds) * 1000), ticket });
  }
  return versions.at(-1)?.ticket ? versions.filter((v) => v.ticket) : [];
}

const shown = (value) =>
  Array.isArray(value) ? value.toSorted().join(', ') : String(value ?? '(none)');

function edits(versions, started) {
  const parts = [`#### ${versions[0].at.toISOString()}, first published version`];
  for (const [i, { at, ticket }] of versions.entries()) {
    if (i === 0) continue;
    const before = versions[i - 1].ticket;
    const changed = FIELDS.filter((f) => shown(before[f]) !== shown(ticket[f]));
    if (changed.length === 0) continue;
    const when = at > started ? 'AFTER THE WORK STARTED' : 'before the work started';
    const sides = changed.map(
      (f) => `${f} was:\n${shown(before[f])}\n\n${f} became:\n${shown(ticket[f])}`
    );
    parts.push(`#### ${at.toISOString()}, ${when}: ${changed.join(', ')}\n\n${sides.join('\n\n')}`);
  }
  return parts.join('\n\n');
}

function describeTicket(id, versions, firstCommit) {
  const inProgress = versions.find((v) => v.ticket.status === 'in_progress')?.at ?? firstCommit;
  const started = inProgress < firstCommit ? inProgress : firstCommit;
  const now = versions.at(-1).ticket;
  const fields = FIELDS.filter((f) => now[f]?.length).map((f) => `${f}:\n${shown(now[f])}`);
  return `## Ticket ${id}, as it is now\n\n${fields.join('\n\n')}\n\n### Edits (work started ${started.toISOString()})\n\n${edits(versions, started)}\n`;
}

function main() {
  const names = ['repo', 'ref', 'pr', 'commits', 'out', 'labels'];
  const options = Object.fromEntries(names.map((n) => [n, { type: 'string' }]));
  const { values } = parseArgs({ options });
  const missing = names.filter((n) => !values[n]);
  if (missing.length) fail(`missing --${missing.join(', --')}`);
  const { title } = JSON.parse(readFileSync(values.pr, 'utf8'));
  const lines = readFileSync(values.commits, 'utf8').split('\n').filter(Boolean);
  const commits = lines.map((l) => JSON.parse(l));
  const firstCommit = new Date(Math.min(...commits.map((c) => Date.parse(c.authored))));
  if (Number.isNaN(firstCommit.getTime())) fail('the pull request has no commit with a date');
  const main = SUBJECT_TICKET.exec(title)?.[1];
  if (!main) fail('the title names no ticket: it ends in the ticket name in parentheses');
  const named = commits.map((c) => SUBJECT_TICKET.exec(c.message.split('\n')[0])?.[1]);
  const parts = [];
  const labels = new Set();
  for (const id of new Set([main, ...named.filter(Boolean)])) {
    const versions = versionsOf(values.repo, values.ref, id);
    if (versions.length === 0) {
      if (id === main) fail(`the title names no known ticket: ${id}`);
      parts.push(`No ticket has the name ${id}, which a commit gives.\n`);
      continue;
    }
    for (const { ticket } of versions) for (const label of ticket.labels ?? []) labels.add(label);
    parts.push(describeTicket(id, versions, firstCommit));
    process.stdout.write(`ticket-history: ${id}, ${versions.length} published versions\n`);
  }
  writeFileSync(values.out, parts.join('\n'));
  writeFileSync(values.labels, JSON.stringify([...labels]));
}

main();
