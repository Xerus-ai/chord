import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { FullGitStatus, GitChange } from '@shared/git';
import type { ExecResult, IExecutionContext } from '@main/core/execution-context/types';
import type { FileSystemProvider } from '@main/core/fs/types';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { log } from '@main/lib/logger';
import { resolvesInside } from '@main/utils/path-containment';
import { QUEUED_TIMEOUT_MS, ranOutOfTime, within } from '../bounded-git';
import { assertInsideCheckout } from '../checkout-path';
import { queueIndexOp } from '../git-index-queue';
import { parseNumstat, type NumstatCounts } from '../numstat';
import { countAddedLines, countFileAddedLines } from '../untracked-line-counts';
import { WORKING_TREE_DIFF } from '../working-tree-diff';
import { mapStatus, MAX_DIFF_CONTENT_BYTES } from './git-utils';
import {
  MAX_STATUS_FILES,
  StatusParser,
  TooManyFilesChangedError,
  type IFileStatus,
} from './status-parser';
import { readUncommittedTotal } from './uncommitted-total';

/** A rename is two rows, as in the Changes tab: a row can then be staged or discarded by its own path. */
async function runStatusZ(ctx: IExecutionContext, parser: StatusParser): Promise<void> {
  await ctx.execStreaming(
    GIT_EXECUTABLE,
    ['--no-optional-locks', 'status', '-z', '-uall', '--no-renames'],
    (chunk) => {
      parser.update(chunk);
      return !parser.tooManyFiles;
    }
  );
  if (parser.tooManyFiles) throw new TooManyFilesChangedError();
}

/** The lines a new file adds, counted by the rule the Changes tab and the sidebar use. */
async function readUntrackedAdditions(
  ctx: IExecutionContext,
  fs: FileSystemProvider,
  filePath: string
): Promise<number> {
  if (ctx.supportsLocalSpawn) return countFileAddedLines(path.resolve(ctx.root ?? '', filePath));
  const result = await fs.read(filePath, MAX_DIFF_CONTENT_BYTES);
  return result.truncated ? 0 : countAddedLines(Buffer.from(result.content));
}

async function buildFullGitStatus(
  ctx: IExecutionContext,
  entries: IFileStatus[],
  stagedNumstat: Map<string, NumstatCounts>,
  unstagedNumstat: Map<string, NumstatCounts>,
  currentBranch: string | null,
  fs: FileSystemProvider
): Promise<FullGitStatus> {
  const staged: GitChange[] = [];
  const unstaged: GitChange[] = [];
  const untracked: GitChange[] = [];

  for (const e of entries) {
    const code = `${e.x}${e.y}`;
    const filePath = e.path;
    const status = mapStatus(code);

    if (e.x !== ' ' && e.x !== '?') {
      const ns = stagedNumstat.get(filePath);
      staged.push({
        path: filePath,
        status,
        additions: ns?.additions ?? 0,
        deletions: ns?.deletions ?? 0,
      });
    }

    const isUntracked = code === '??';
    const hasUnstaged = code[1] !== ' ' && code[1] !== '?';
    if (!isUntracked && !hasUnstaged) {
      continue;
    }

    let additions = unstagedNumstat.get(filePath)?.additions ?? 0;
    const deletions = unstagedNumstat.get(filePath)?.deletions ?? 0;

    if (additions === 0 && deletions === 0 && code.includes('?')) {
      try {
        additions = await readUntrackedAdditions(ctx, fs, filePath);
      } catch (error) {
        log.warn('[git] could not count the lines of a new file', {
          filePath,
          error: String(error),
        });
      }
    }

    // A new file is neither a change to a tracked file nor staged: its own
    // group, so the Changes panel can order it (Settings › Git).
    (isUntracked ? untracked : unstaged).push({
      path: filePath,
      status,
      additions,
      deletions,
    });
  }

  const totalAdded = staged.reduce((s, c) => s + c.additions, 0);
  const totalDeleted = staged.reduce((s, c) => s + c.deletions, 0);

  const uncommitted = await readUncommittedTotal(ctx, { staged, unstaged, untracked });

  return { staged, unstaged, untracked, currentBranch, totalAdded, totalDeleted, uncommitted };
}

export async function loadFullStatus(
  ctx: IExecutionContext,
  fs: FileSystemProvider,
  getCurrentBranch: () => Promise<string | null>
): Promise<FullGitStatus> {
  try {
    const parser = new StatusParser();
    const [, stagedRes, unstagedRes, currentBranch] = await Promise.all([
      runStatusZ(ctx, parser),
      ctx
        .exec(GIT_EXECUTABLE, [...WORKING_TREE_DIFF, '--numstat', '--no-renames', '--cached'])
        .catch(() => ({
          stdout: '',
        })),
      ctx
        .exec(GIT_EXECUTABLE, [...WORKING_TREE_DIFF, '--numstat', '--no-renames'])
        .catch(() => ({ stdout: '' })),
      getCurrentBranch(),
    ]);

    const stagedNumstat = parseNumstat(stagedRes.stdout);
    const unstagedNumstat = parseNumstat(unstagedRes.stdout);

    if (parser.status.length > MAX_STATUS_FILES || parser.tooManyFiles) {
      throw new TooManyFilesChangedError();
    }

    return await buildFullGitStatus(
      ctx,
      parser.status,
      stagedNumstat,
      unstagedNumstat,
      currentBranch,
      fs
    );
  } catch (e) {
    if (e instanceof TooManyFilesChangedError) throw e;
    return {
      staged: [],
      unstaged: [],
      untracked: [],
      currentBranch: null,
      totalAdded: 0,
      totalDeleted: 0,
      uncommitted: null,
    };
  }
}

export async function getStatus(
  getFullStatus: () => Promise<FullGitStatus>
): Promise<{ changes: GitChange[]; currentBranch: string | null }> {
  try {
    const full = await getFullStatus();
    const byPath = new Map<string, GitChange>();
    for (const c of full.staged) {
      byPath.set(c.path, { ...c });
    }
    for (const c of [...full.unstaged, ...full.untracked]) {
      const prev = byPath.get(c.path);
      if (prev) {
        byPath.set(c.path, {
          path: c.path,
          status: c.status,
          additions: prev.additions + c.additions,
          deletions: prev.deletions + c.deletions,
        });
      } else {
        byPath.set(c.path, c);
      }
    }
    return { changes: [...byPath.values()], currentBranch: full.currentBranch };
  } catch (e) {
    if (e instanceof TooManyFilesChangedError) throw e;
    return { changes: [], currentBranch: null };
  }
}

export async function getStagedChanges(getFullStatus: () => Promise<FullGitStatus>): Promise<{
  changes: GitChange[];
  totalAdded: number;
  totalDeleted: number;
}> {
  try {
    const full = await getFullStatus();
    return {
      changes: full.staged,
      totalAdded: full.totalAdded,
      totalDeleted: full.totalDeleted,
    };
  } catch (e) {
    if (e instanceof TooManyFilesChangedError) {
      return { changes: [], totalAdded: 0, totalDeleted: 0 };
    }
    throw e;
  }
}

export async function getUnstagedChanges(
  getFullStatus: () => Promise<FullGitStatus>
): Promise<{ changes: GitChange[] }> {
  try {
    const full = await getFullStatus();
    return { changes: [...full.unstaged, ...full.untracked] };
  } catch (e) {
    if (e instanceof TooManyFilesChangedError) {
      return { changes: [] };
    }
    throw e;
  }
}

/** Runs a git command on the files named, never on others a name matches as a pattern. */
function gitOnFiles(
  ctx: IExecutionContext,
  args: string[],
  filePaths: string[],
  timeoutMs = QUEUED_TIMEOUT_MS
): Promise<ExecResult> {
  return ctx.exec(
    GIT_EXECUTABLE,
    [...args, '--', ...filePaths.map((filePath) => `:(literal)${filePath}`)],
    within(timeoutMs)
  );
}

export async function stageFiles(ctx: IExecutionContext, filePaths: string[]): Promise<void> {
  if (filePaths.length === 0) return;
  await queueIndexOp(ctx, () => gitOnFiles(ctx, ['add'], filePaths));
}

export async function stageAllFiles(ctx: IExecutionContext): Promise<void> {
  await queueIndexOp(ctx, () => ctx.exec(GIT_EXECUTABLE, ['add', '-A'], within(QUEUED_TIMEOUT_MS)));
}

export async function unstageFiles(ctx: IExecutionContext, filePaths: string[]): Promise<void> {
  if (filePaths.length === 0) return;
  await queueIndexOp(ctx, () => gitOnFiles(ctx, ['reset', '-q'], filePaths));
}

export async function unstageAllFiles(ctx: IExecutionContext): Promise<void> {
  await queueIndexOp(ctx, () =>
    ctx.exec(GIT_EXECUTABLE, ['reset', '-q'], within(QUEUED_TIMEOUT_MS))
  );
}

/** Git's own word that the branch has no commit. For a branch it cannot read, it says the same but names no branch. */
async function hasNoCommits(ctx: IExecutionContext, timeoutMs: number): Promise<boolean> {
  const { stdout } = await ctx.exec(
    GIT_EXECUTABLE,
    ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=no'],
    within(timeoutMs)
  );
  const [commit, branch] = stdout.split('\n');
  return commit === '# branch.oid (initial)' && branch !== '# branch.head (unknown)';
}

/** Which of the files HEAD has. Throws when git cannot tell: a file it does not list is deleted. */
async function filesInHead(
  ctx: IExecutionContext,
  filePaths: string[],
  timeoutMs: number
): Promise<Set<string>> {
  try {
    const args = ['ls-tree', '-z', '--name-only', 'HEAD'];
    const { stdout } = await gitOnFiles(ctx, args, filePaths, timeoutMs);
    return new Set(stdout.split('\0').filter(Boolean));
  } catch (error) {
    if (!ranOutOfTime(error) && (await hasNoCommits(ctx, timeoutMs).catch(() => false))) {
      return new Set();
    }
    throw error;
  }
}

/**
 * Deletes exactly the entry git named: a link goes, not what it points to.
 * Not through `FileSystemProvider`, which follows links and reads a backslash
 * in a name as a folder separator.
 */
async function removeNewFile(
  ctx: IExecutionContext,
  filePath: string,
  timeoutMs: number
): Promise<void> {
  if (ctx.supportsLocalSpawn) await rm(path.resolve(ctx.root ?? '', filePath), { force: true });
  else await ctx.exec('rm', ['-f', '--', filePath], within(timeoutMs));
}

/** Exits 3 when the folder `$1`, links followed, is not the working folder or below it. */
const FOLDER_IS_INSIDE = `root=$(pwd -P) || exit 1
[ -d "$1" ] || exit 0
cd -P -- "$1" || exit 1
case "$(pwd -P)/" in "$root"/*) ;; *) exit 3 ;; esac`;

/**
 * Git never works beyond a link, but `removeNewFile` would. The parent is what
 * counts: a link that is itself the discarded file is removed as a link. A
 * parent that is gone holds nothing to remove.
 */
async function assertParentInsideCheckout(
  ctx: IExecutionContext,
  filePath: string,
  timeoutMs: number
): Promise<void> {
  const refusal = new Error(`path resolves outside the repo: ${filePath}`);
  if (ctx.supportsLocalSpawn) {
    const root = path.resolve(ctx.root ?? '');
    if (!resolvesInside(root, path.dirname(path.resolve(root, filePath)))) throw refusal;
    return;
  }
  const parent = path.posix.dirname(filePath);
  try {
    await ctx.exec('sh', ['-c', FOLDER_IS_INSIDE, 'sh', parent], within(timeoutMs));
  } catch (error) {
    throw (error as { code?: unknown }).code === 3 ? refusal : error;
  }
}

/** `revertFiles` for a caller that already has the checkout's turn. */
export async function revertFilesInTurn(
  ctx: IExecutionContext,
  filePaths: string[],
  timeoutMs = QUEUED_TIMEOUT_MS
): Promise<void> {
  if (filePaths.length === 0) return;
  for (const filePath of filePaths) assertInsideCheckout(ctx, filePath);

  const inHead = await filesInHead(ctx, filePaths, timeoutMs);
  const tracked = filePaths.filter((f) => inHead.has(f));
  const untracked = filePaths.filter((f) => !inHead.has(f));
  for (const filePath of untracked) await assertParentInsideCheckout(ctx, filePath, timeoutMs);

  if (tracked.length > 0) await gitOnFiles(ctx, ['checkout', 'HEAD'], tracked, timeoutMs);
  if (untracked.length === 0) return;
  const unstage = ['rm', '--cached', '--force', '--ignore-unmatch'];
  await gitOnFiles(ctx, unstage, untracked, timeoutMs);
  for (const filePath of untracked) await removeNewFile(ctx, filePath, timeoutMs);
}

/**
 * Drops every change to the files, staged and unstaged: one HEAD has goes back
 * to HEAD, any other leaves the index and the disk.
 */
export async function revertFiles(
  ctx: IExecutionContext,
  filePaths: string[],
  timeoutMs = QUEUED_TIMEOUT_MS
): Promise<void> {
  await queueIndexOp(ctx, () => revertFilesInTurn(ctx, filePaths, timeoutMs));
}

export async function revertAllFiles(ctx: IExecutionContext): Promise<void> {
  await queueIndexOp(ctx, async () => {
    await ctx.exec(GIT_EXECUTABLE, ['reset', '--hard'], within(QUEUED_TIMEOUT_MS));
    await ctx.exec(GIT_EXECUTABLE, ['clean', '-fd'], within(QUEUED_TIMEOUT_MS));
  });
}

/**
 * Every path `.gitignore` excludes, with wholly ignored directories collapsed
 * to one entry each.
 *
 * `--directory` is the whole point: without it a repository with
 * `node_modules` reports forty thousand paths to answer a question the file
 * tree asks about a few dozen visible rows. With it the answer is a list of
 * prefixes, which is what the renderer matches against.
 */
export async function listIgnoredPaths(ctx: IExecutionContext): Promise<string[]> {
  const { stdout } = await ctx.exec(GIT_EXECUTABLE, [
    '-c',
    'core.quotepath=false',
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory',
  ]);
  return stdout.split('\n').filter(Boolean);
}
