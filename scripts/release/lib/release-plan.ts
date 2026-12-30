import { execFileSync } from 'node:child_process';
import { SUBJECT_PATTERN, untoldSubjects } from './changelog.ts';

/**
 * What the next release carries (devstation-g98j, C3): `readReleaseCommits`, each held to the commit
 * rule, and the version the commits since the last stable tag add up to. The first
 * release is v1.0.0; after it a feature bumps the minor and anything else the patch. A major bump
 * is refused: it needs a mission (D12). The release gate's notes phase reads this through
 * release-plan.ts.
 */

export interface ReleaseTagParts {
  major: number;
  minor: number;
  patch: number;
  canary: number | null;
}

export interface ReleaseCommit {
  sha: string;
  subject: string;
}

export interface ReleasePlan {
  /** The release the range starts after (`readRangeStart`), or null before the first one. */
  from: string | null;
  tag: string;
  /** What the release tells (`readReleaseCommits`). */
  commits: ReleaseCommit[];
}

const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-canary\.(0|[1-9]\d*))?$/;

/** The parts of a release tag: `vX.Y.Z` (stable) or `vX.Y.Z-canary.N`. Anything else throws. */
export function parseReleaseTag(tag: string): ReleaseTagParts {
  const m = RELEASE_TAG.exec(tag);
  if (!m) throw new Error(`${tag} is not a release tag (vX.Y.Z or vX.Y.Z-canary.N)`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    canary: m[4] === undefined ? null : Number(m[4]),
  };
}

const isBreaking = (message: string) =>
  /^[a-z]+(\([a-z0-9-]+\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message);

/** The tag after `previous` (a stable tag, or null for the first release) for these commit messages. */
export function nextReleaseTag(previous: string | null, messages: string[]): string {
  if (messages.length === 0)
    throw new Error('no commits since the last release: nothing to release');
  const breaking = messages.find(isBreaking);
  if (breaking) {
    throw new Error(`a major release needs a mission (D12): ${breaking.split('\n')[0]}`);
  }
  if (previous === null) return 'v1.0.0';
  const { major, minor, patch } = parseReleaseTag(previous);
  const hasFeature = messages.some((message) => /^feat(\(|:)/.test(message));
  return hasFeature ? `v${major}.${minor + 1}.0` : `v${major}.${minor}.${patch + 1}`;
}

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

export type ReleaseChannel = 'stable' | 'canary';

/** Release tags rank by version; a canary sorts below its stable release. */
function rank(tag: string): number[] {
  const { major, minor, patch, canary } = parseReleaseTag(tag);
  return [major, minor, patch, canary ?? Number.MAX_SAFE_INTEGER];
}

/**
 * The newest release tag `ref` holds that a release of `channel` counts from, or null: any release
 * for a canary, only a stable one for a stable release. `except` is the tag being released, which
 * `ref` holds already when a release runs again.
 */
export function readNewestTag(
  cwd: string,
  ref: string,
  channel: ReleaseChannel,
  except?: string
): string | null {
  const tags = git(cwd, ['tag', '--merged', ref, '--list', 'v*'])
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => RELEASE_TAG.test(tag) && tag !== except)
    .filter((tag) => channel === 'canary' || parseReleaseTag(tag).canary === null);
  tags.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3] - y[3];
  });
  return tags.at(-1) ?? null;
}

/**
 * Where the range of the release `tag` starts, for `ref`: the one answer its plan, its CHANGELOG
 * section and the preflight's checks of that section share. A canary tells what is new since the
 * release before it, canary or stable; a stable release, what is new since the last stable one.
 */
export function readRangeStart(cwd: string, tag: string, ref: string): string | null {
  const channel = parseReleaseTag(tag).canary === null ? 'stable' : 'canary';
  return readNewestTag(cwd, ref, channel, tag);
}

/** The canary tag after every existing canary of `stable`'s version (a tag name is global). */
function nextCanaryTag(cwd: string, stable: string): string {
  const taken = git(cwd, ['tag', '--list', `${stable}-canary.*`])
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => RELEASE_TAG.test(tag))
    .map((tag) => parseReleaseTag(tag).canary ?? 0);
  return `${stable}-canary.${Math.max(0, ...taken) + 1}`;
}

/**
 * The non-merge commits of `from..to` (null: all of `to`), oldest first: parents before children,
 * not by date. `paths` keeps the commits that touch one of them.
 */
function readCommits(
  cwd: string,
  from: string | null,
  to: string,
  paths: string[] = []
): (ReleaseCommit & { message: string })[] {
  // --end-of-options: a ref starting with '-' is a revision, never a git log option.
  // %x1f between sha and message, %x1e after each commit: neither occurs in a commit message.
  const out = git(cwd, [
    'log',
    '--no-merges',
    '--topo-order',
    '--reverse',
    '--full-history',
    '--format=%H%x1f%B%x1e',
    '--end-of-options',
    from ? `${from}..${to}` : to,
    '--',
    ...paths,
  ]);
  return out
    .split('\x1e')
    .map((record) => record.trim())
    .filter((record) => record !== '')
    .map((record) => {
      const [sha, message] = record.split('\x1f');
      return { sha, message: message.trim(), subject: message.trim().split('\n')[0] };
    });
}

/**
 * The commits the release `tag`, made at `ref`, brings without a line in its CHANGELOG section: a
 * PR that reached main after the section was written. A commit that touches only the website's
 * notes changes nothing in the app and needs no line.
 */
export function readUntold(cwd: string, tag: string, ref: string): ReleaseCommit[] {
  const range = readCommits(cwd, readRangeStart(cwd, tag, ref), ref, [
    ':(top,exclude)release-notes',
  ]);
  const untold = untoldSubjects(
    git(cwd, ['show', `${ref}:CHANGELOG.md`]),
    tag,
    range.map((commit) => commit.subject)
  );
  return range.filter((commit) => untold.includes(commit.subject));
}

/**
 * What the release `tag`, made at `ref`, tells: the commits since the release it starts after, and
 * before them the ones that release shipped without telling. `late` counts the latter.
 */
export function readReleaseCommits(
  cwd: string,
  tag: string,
  ref: string
): { from: string | null; late: number; commits: ReleaseCommit[] } {
  const from = readRangeStart(cwd, tag, ref);
  const late = from === null ? [] : readUntold(cwd, from, from);
  const commits = [...late, ...readCommits(cwd, from, ref)];
  return {
    from,
    late: late.length,
    commits: commits.map(({ sha, subject }) => ({ sha, subject })),
  };
}

/**
 * The release plan for the repository at `cwd`; throws naming every commit that breaks the rule.
 * The version is always counted from the last stable tag, so a canary keeps the version of the
 * stable release it precedes; its own range is shorter.
 */
export function readReleasePlan(cwd: string, channel: ReleaseChannel = 'stable'): ReleasePlan {
  const lastStable = readNewestTag(cwd, 'HEAD', 'stable');
  const sinceStable = readCommits(cwd, lastStable, 'HEAD');
  const breakers = sinceStable.filter((commit) => !SUBJECT_PATTERN.test(commit.subject));
  if (breakers.length > 0) {
    const lines = breakers.map((commit) => `${commit.sha.slice(0, 12)} ${commit.subject}`);
    throw new Error(`these commits break the commit rule:\n${lines.join('\n')}`);
  }
  const stable = nextReleaseTag(
    lastStable,
    sinceStable.map((commit) => commit.message)
  );
  const tag = channel === 'canary' ? nextCanaryTag(cwd, stable) : stable;
  const { from, late, commits } = readReleaseCommits(cwd, tag, 'HEAD');
  if (commits.length === late) throw new Error(`no commits since ${from}: nothing to release`);
  return { from, tag, commits };
}
