import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * devstation-2dgv.236: the reviewer on GitHub reads the ticket from the published ticket export and sees
 * every edit of it, since a session can edit the ticket it is judged by. Real git history, as published.
 */
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'ticket-history.mjs');
const dir = mkdtempSync(join(tmpdir(), 'ticket-history-'));
const repo = join(dir, 'tickets');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function git(args: string[], at?: string) {
  const env = { ...process.env, ...(at && { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }) };
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

type Ticket = Record<string, unknown> & { id: string };
function publish(at: string, ...tickets: Ticket[]) {
  writeFileSync(
    join(repo, '.beads', 'issues.jsonl'),
    tickets.map((t) => `${JSON.stringify(t)}\n`).join('')
  );
  git(['add', '-A']);
  git(['commit', '-q', '-m', `publish ${at}`], at);
}

const base = { id: 'chord-a1.4', title: 'Say why an item is unreadable', labels: ['area:db'] };
const child = { id: 'chord-a1.40', title: 'Another ticket', description: 'SECRET NEIGHBOUR' };

beforeAll(() => {
  mkdirSync(join(repo, '.beads'), { recursive: true });
  git(['init', '-q', '-b', 'beads-sync']);
  git(['config', 'user.name', 'Publisher']);
  git(['config', 'user.email', 'p@example.com']);
  const open = { ...base, status: 'open', description: 'A sentence per cause.' };
  publish('2026-12-01T10:00:00Z', open, child);
  const clear = { ...open, description: 'A plain sentence per cause.' };
  publish('2026-12-01T11:00:00Z', clear, child);
  const started = { ...clear, status: 'in_progress' };
  publish('2026-12-01T12:00:00Z', started, child);
  // A publish that touches another ticket only is no edit of this one.
  publish('2026-12-01T12:30:00Z', started, { ...child, title: 'Renamed' });
  publish(
    '2026-12-01T13:00:00Z',
    { ...started, description: 'A sentence for one cause.', labels: ['area:main'] },
    child
  );
});

type Run = { opened?: string; total?: number; activity?: string[] };
function history(
  title: string,
  commits: { message: string; authored: string }[],
  { opened = '2026-12-01T20:00:00Z', total = commits.length, activity = [] }: Run = {}
) {
  writeFileSync(join(dir, 'pr.json'), JSON.stringify({ number: 7, title, body: '', head: 'a' }));
  writeFileSync(join(dir, 'commits.jsonl'), commits.map((c) => JSON.stringify(c)).join('\n'));
  const log = ['push', 'branch_creation', ...activity];
  writeFileSync(
    join(dir, 'activity.jsonl'),
    log.map((t) => JSON.stringify({ activity_type: t })).join('\n')
  );
  rmSync(join(dir, 'ticket.md'), { force: true });
  const args = ['--repo', repo, '--ref', 'beads-sync'];
  args.push('--pr', join(dir, 'pr.json'), '--commits', join(dir, 'commits.jsonl'));
  args.push('--out', join(dir, 'ticket.md'), '--labels', join(dir, 'labels.json'));
  args.push('--opened', opened, '--total', String(total));
  args.push('--activity', join(dir, 'activity.jsonl'));
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}
const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const late = { message: 'fix(main): it (chord-a1.4)', authored: '2026-12-01T12:45:00Z' };

describe('the ticket as the reviewer sees it (devstation-2dgv.236)', () => {
  it('shows the ticket as it is now and every edit, those after the work started marked', () => {
    const r = history('fix(main): say why (chord-a1.4)', [late]);
    expect(r.status, r.stderr).toBe(0);
    const text = read('ticket.md');
    const now = text.slice(0, text.indexOf('### Edits'));
    expect(now).toContain('A sentence for one cause.');
    expect(now).not.toContain('A plain sentence');
    const [, ...edits] = text.split('\n#### ');
    expect(edits.map((e) => e.split('\n')[0])).toEqual([
      '2026-12-01T10:00:00.000Z, first published version',
      '2026-12-01T11:00:00.000Z, before the work started: description',
      '2026-12-01T13:00:00.000Z, AFTER THE WORK STARTED: description, labels',
    ]);
    // Both sides of the edit, so a dropped criterion shows.
    expect(edits[2]).toContain('A plain sentence per cause.');
    expect(edits[2]).toContain('A sentence for one cause.');
    expect(text).not.toContain('SECRET NEIGHBOUR');
  });

  it('starts the work at the first commit when that is earlier than the ticket says', () => {
    const early = { ...late, authored: '2026-12-01T10:30:00Z' };
    history('fix(main): say why (chord-a1.4)', [late, early]);
    expect(read('ticket.md')).toContain('2026-12-01T11:00:00.000Z, AFTER THE WORK STARTED');
  });

  it('keeps a label the ticket no longer has', () => {
    history('fix(main): say why (chord-a1.4)', [late]);
    expect(JSON.parse(read('labels.json')).sort()).toEqual(['area:db', 'area:main']);
  });

  it('adds a ticket only a commit names, and says which name is no ticket', () => {
    const other = { ...late, message: 'fix(main): that (chord-a1.40)\n\nbody' };
    const none = { ...late, message: 'chore: seed (t-0)' };
    history('fix(main): say why (chord-a1.4)', [late, other, none]);
    expect(read('ticket.md')).toContain('SECRET NEIGHBOUR');
    expect(read('ticket.md')).toContain('No ticket has the name t-0');
  });

  it('fails when the title names no known ticket, and prints nothing of any ticket', () => {
    for (const title of ['fix(main): say why', 'fix(main): say why (chord-zz)']) {
      const r = history(title, [late]);
      expect(r.status, title).toBe(2);
      expect(r.stderr).toContain('the title names no');
    }
    const ok = history('fix(main): say why (chord-a1.4)', [late]);
    expect(ok.stdout + ok.stderr).not.toMatch(/sentence|unreadable|area:/i);
  });
});

/** The security review of 2026-12-31: ways a session could hide an edit of the ticket that judges it. */
describe('an edit cannot be hidden (devstation-2dgv.236)', () => {
  const heads = () =>
    read('ticket.md')
      .split('\n')
      .filter((l) => l.startsWith('#### '));

  it('marks an edit published together with the claim, and every edit when all dates are late', () => {
    const quick = { id: 'chord-b2', title: 'Quick', status: 'open', description: 'All of it.' };
    publish('2026-12-02T10:00:00Z', quick);
    publish('2026-12-02T11:00:00Z', { ...quick, status: 'in_progress', description: 'A part.' });
    const future = { message: 'fix: quick (chord-b2)', authored: '2027-06-01T00:00:00Z' };
    history('fix: quick (chord-b2)', [future], { opened: '2026-12-02T12:00:00Z' });
    expect(heads().at(-1)).toContain('AFTER THE WORK STARTED: description');
    // Never claimed: the pull request's opening, which GitHub dates, bounds the start.
    const loose = { id: 'chord-b3', title: 'Loose', status: 'open', description: 'All of it.' };
    publish('2026-12-03T10:00:00Z', loose);
    publish('2026-12-03T14:00:00Z', { ...loose, description: 'A part.' });
    const named = { ...future, message: 'fix: loose (chord-b3)' };
    history('fix: loose (chord-b3)', [named], { opened: '2026-12-03T12:00:00Z' });
    expect(heads().at(-1)).toContain('AFTER THE WORK STARTED: description');
  });

  it('marks a ticket first published after the work started', () => {
    const early = { message: 'fix: loose (chord-b3)', authored: '2026-12-01T00:00:00Z' };
    history('fix: loose (chord-b3)', [early]);
    expect(heads()[0]).toContain('first published version, AFTER THE WORK STARTED');
  });

  it('dates a backdated publish by the publish before it', () => {
    const slow = { id: 'chord-b4', title: 'Slow', status: 'in_progress', description: 'All.' };
    publish('2026-12-04T10:00:00Z', slow);
    publish('2026-11-01T00:00:00Z', { ...slow, description: 'A part.' });
    const commit = { message: 'fix: slow (chord-b4)', authored: '2026-12-04T11:00:00Z' };
    history('fix: slow (chord-b4)', [commit]);
    expect(heads().at(-1)).toBe(
      '#### 2026-12-04T10:00:00.000Z, AFTER THE WORK STARTED: description'
    );
  });

  it('refuses a history that was rewritten, or a list of commits that is not whole', () => {
    for (const type of ['force_push', 'branch_deletion', 'branch_creation']) {
      const r = history('fix(main): say why (chord-b4)', [late], { activity: [type] });
      expect(r.status, type).toBe(2);
      expect(r.stderr).toContain('rewritten');
    }
    const short = history('fix(main): say why (chord-b4)', [late], { total: 2 });
    expect(short.status).toBe(2);
    expect(short.stderr).toContain('1 of 2 commits');
  });

  it('refuses a history with a merge, whose other side the log does not show', () => {
    git(['switch', '-q', '-c', 'side']);
    publish('2026-12-05T10:00:00Z', { id: 'chord-b4', title: 'Slow', description: 'Nothing.' });
    git(['switch', '-q', 'beads-sync']);
    git(['merge', '-q', '-s', 'ours', '-m', 'merge', 'side', '--no-ff']);
    const r = history('fix(main): say why (chord-b4)', [late]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a merge');
  });
});
