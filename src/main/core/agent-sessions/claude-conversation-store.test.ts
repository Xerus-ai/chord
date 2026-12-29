import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { shortNameOf } from '@main/core/utils/_testing/short-name-of';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import {
  encodeClaudeProjectDir,
  resolveClaudeResumeId,
  resolveClaudeTranscriptPath,
} from './claude-conversation-store';

// A real Claude config directory: one project with one persisted conversation.
const configDir = mkdtempSync(join(tmpdir(), 'claude-config-'));
const cwd = 'D:\\Work\\chord';
const kept = '11111111-1111-4111-8111-111111111111';
const pruned = '9d517381-0000-4000-8000-000000000000';
mkdirSync(join(configDir, 'projects', 'D--Work-chord'), { recursive: true });
writeFileSync(join(configDir, 'projects', 'D--Work-chord', `${kept}.jsonl`), '{}\n');
const previousConfigDir = process.env.CLAUDE_CONFIG_DIR;
process.env.CLAUDE_CONFIG_DIR = configDir;

/**
 * A lane path whose encoding is 211 characters — past the 200 the SDK keeps.
 * The expected directory name below follows the SDK 0.3.265 naming rule as
 * Chord's own implementation states it (claude-conversation-store.ts): the
 * first 200 encoded characters, `-`, then `Math.abs(hash(cwd)).toString(36)`
 * of a 31-multiplier string hash.
 */
const longCwd =
  'C:\\Users\\dev\\chord\\worktrees\\payments-service-monorepo\\payments-service-monorepo\\payments-service-monorepo\\payments-service-monorepo\\raghav\\eng-4242-migrate-the-ledger-reconciliation-job-to-the-new-scheduler-a3f';
const longDir =
  'C--Users-dev-chord-worktrees-payments-service-monorepo-payments-service-monorepo-payments-service-monorepo-payments-service-monorepo-raghav-eng-4242-migrate-the-ledger-reconciliation-job-to-the-new-sc-3oz64a';

afterAll(() => {
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir;
  removeDirSync(configDir);
});

describe('encodeClaudeProjectDir', () => {
  it('replaces every character outside [A-Za-z0-9] with -', () => {
    expect(encodeClaudeProjectDir('D:\\Work\\chord')).toBe('D--Work-chord');
    expect(encodeClaudeProjectDir('/home/dev/my_repo.v2')).toBe('-home-dev-my-repo-v2');
  });

  it('keeps an encoding of exactly 200 characters whole', () => {
    const cwd200 = `C:\\${'x'.repeat(197)}`;
    expect(encodeClaudeProjectDir(cwd200)).toBe(`C--${'x'.repeat(197)}`);
  });

  it('caps a longer encoding at 200 characters plus the SDK hash suffix', () => {
    expect(encodeClaudeProjectDir(longCwd)).toBe(longDir);
    expect(encodeClaudeProjectDir(`C:\\${'x'.repeat(198)}`)).toBe(`C--${'x'.repeat(197)}-gi8wd7`);
  });
});

describe('resolveClaudeResumeId', () => {
  it('resumes a conversation Claude Code still has', () => {
    expect(resolveClaudeResumeId(cwd, true, kept)).toBe(kept);
  });

  it('starts fresh when the conversation was pruned', () => {
    expect(resolveClaudeResumeId(cwd, true, pruned)).toBeUndefined();
  });

  it('starts fresh when the conversation lives under another directory', () => {
    expect(resolveClaudeResumeId('D:\\Work\\other', true, kept)).toBeUndefined();
  });

  it('starts fresh when no resume was asked for, or there is no id', () => {
    expect(resolveClaudeResumeId(cwd, false, kept)).toBeUndefined();
    expect(resolveClaudeResumeId(cwd, true, undefined)).toBeUndefined();
  });
});

describe('a lane reached by another spelling of its folder', () => {
  const session = '44444444-4444-4444-8444-444444444444';
  let root: string;
  let lane: string;
  let linked: string;

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'claude-lane-')));
    lane = join(root, 'lane');
    linked = join(root, 'linked');
    mkdirSync(lane);
    symlinkSync(lane, linked, 'junction');
  });

  afterEach(() => removeDirSync(root));

  /** Writes a transcript in the project directory named after `spelling`; returns its path. */
  function keepUnder(spelling: string): string {
    const dir = join(configDir, 'projects', spelling.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${session}.jsonl`);
    writeFileSync(file, '{}\n');
    return file;
  }

  it('finds the conversation kept under the real path, where Claude writes', () => {
    const file = keepUnder(lane);
    expect(resolveClaudeTranscriptPath(linked, session)).toBe(file);
  });

  // Claude Code keeps a Windows short name or a `subst` drive as spelled, and earlier forks were
  // moved to the spelled path: missing one starts a fresh conversation, or retires the chat.
  it('finds the conversation kept under the path as spelled', () => {
    const file = keepUnder(linked);
    expect(resolveClaudeTranscriptPath(linked, session)).toBe(file);
  });

  // An imported session, or a fork an earlier version wrote: `claude --resume` looks under its own
  // name for the folder alone. Both names stay one file, so a `claude` run there keeps its history.
  it('puts a conversation kept under another name where the CLI resumes it', () => {
    const kept = keepUnder(linked);
    expect(resolveClaudeResumeId(linked, true, session)).toBe(session);
    const resumed = join(
      configDir,
      'projects',
      lane.replace(/[^A-Za-z0-9]/g, '-'),
      `${session}.jsonl`
    );
    appendFileSync(resumed, 'next turn\n');
    expect(readFileSync(kept, 'utf8')).toBe('{}\nnext turn\n');
    expect(resolveClaudeResumeId(linked, true, session)).toBe(session);
  });

  // "No conversation" starts a fresh one, or retires the chat: not an answer to a failed read.
  it('fails on a folder it cannot read', () => {
    const loop = join(root, 'loop');
    symlinkSync(loop, loop, 'junction');
    expect(() => resolveClaudeResumeId(loop, true, session)).toThrow(/ELOOP/);
  });

  it('names the directory Claude runs from: the link followed', () => {
    expect(encodeClaudeProjectDir(linked)).toBe(lane.replace(/[^A-Za-z0-9]/g, '-'));
  });

  // macOS keeps a decomposed name as it was made (`e` and a combining accent, two characters), and
  // the CLI composes the path before naming its directory: one character, one dash.
  it.each([
    ['darwin', 'caf-'],
    ['linux', 'cafe-'],
  ])('names an accented folder on %s as the CLI does there', (platform, name) => {
    const accented = join(root, 'cafe\u0301');
    mkdirSync(accented);
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!original) throw new Error('process.platform has no descriptor');
    Object.defineProperty(process, 'platform', { ...original, value: platform });
    try {
      expect(encodeClaudeProjectDir(accented)).toBe(
        `${root.replace(/[^A-Za-z0-9]/g, '-')}-${name}`
      );
    } finally {
      Object.defineProperty(process, 'platform', original);
    }
  });

  it.runIf(process.platform === 'win32')('finds both spellings of a Windows short name', () => {
    const folder = join(root, 'a lane with a long name');
    mkdirSync(folder);
    const short = shortNameOf(folder);
    expect(short).toContain('~');
    const spelled = keepUnder(short);
    expect(resolveClaudeTranscriptPath(short, session)).toBe(spelled);
    expect(encodeClaudeProjectDir(short)).toBe(short.replace(/[^A-Za-z0-9]/g, '-'));
    removeDirSync(dirname(spelled));
    const long = keepUnder(realpathSync.native(short));
    expect(resolveClaudeTranscriptPath(short, session)).toBe(long);
    expect(resolveClaudeResumeId(short, true, session)).toBe(session);
    expect(resolveClaudeTranscriptPath(short, session)).toBe(spelled);
  });
});

describe('a lane path longer than the 200-character cap', () => {
  const longSession = '22222222-2222-4222-8222-222222222222';
  const cliSession = '33333333-3333-4333-8333-333333333333';
  // The SDK's own directory for the path.
  mkdirSync(join(configDir, 'projects', longDir), { recursive: true });
  writeFileSync(join(configDir, 'projects', longDir, `${longSession}.jsonl`), '{}\n');
  // The CLI runs under Bun and hashes the tail with Bun.hash, so a conversation
  // `claude` wrote can sit under the same 200-character prefix with another
  // suffix; the SDK finds it by that prefix (`sdk.mjs` `ir`/`oR`), and so must Chord.
  const cliDir = `${longDir.slice(0, 200)}-1k2v9qz`;
  mkdirSync(join(configDir, 'projects', cliDir), { recursive: true });
  writeFileSync(join(configDir, 'projects', cliDir, `${cliSession}.jsonl`), '{}\n');

  it('resumes a conversation stored under the SDK directory', () => {
    expect(resolveClaudeResumeId(longCwd, true, longSession)).toBe(longSession);
  });

  it('resumes a conversation stored under the same prefix with the CLI hash', () => {
    expect(resolveClaudeResumeId(longCwd, true, cliSession)).toBe(cliSession);
    expect(resolveClaudeTranscriptPath(longCwd, cliSession)).toBe(
      join(configDir, 'projects', cliDir, `${cliSession}.jsonl`)
    );
  });

  it('starts fresh when no directory under the prefix has the conversation', () => {
    expect(resolveClaudeResumeId(longCwd, true, pruned)).toBeUndefined();
    expect(resolveClaudeTranscriptPath(longCwd, pruned)).toBeNull();
  });

  it('never matches a prefix directory of a different path', () => {
    // Same first 200 encoded characters only if the paths share them; a path
    // that differs inside the prefix must not find the long lane's session.
    const other = longCwd.replace('payments', 'billings');
    expect(resolveClaudeResumeId(other, true, longSession)).toBeUndefined();
  });
});

describe('resolveClaudeTranscriptPath', () => {
  it('names the transcript file for a short path', () => {
    expect(resolveClaudeTranscriptPath(cwd, kept)).toBe(
      join(configDir, 'projects', 'D--Work-chord', `${kept}.jsonl`)
    );
  });

  it('refuses an id that names a file elsewhere', () => {
    mkdirSync(join(configDir, 'projects', 'other'), { recursive: true });
    writeFileSync(join(configDir, 'projects', 'other', `${kept}.jsonl`), '{}\n');
    for (const id of [`../other/${kept}`, `..\\other\\${kept}`, join(configDir, kept), '..', '']) {
      expect(() => resolveClaudeTranscriptPath(cwd, id)).toThrow(/not a Claude session id/);
    }
  });

  it('is null when the conversation is gone', () => {
    expect(resolveClaudeTranscriptPath(cwd, pruned)).toBeNull();
  });
});
