import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { assertInsideCheckout } from '@main/core/git/checkout-path';
import { queueIndexOp } from '@main/core/git/git-index-queue';
import { revertFiles, revertFilesInTurn, stageFiles } from '@main/core/git/impl/git-status-ops';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;

async function runGit(repoPath: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(GIT_EXECUTABLE, args, {
    cwd: repoPath,
    timeout: GIT_TIMEOUT_MS,
  });
  return stdout;
}

/**
 * Paths whose index entry differs from HEAD — a `git checkout -- <file>` on
 * these would only partially revert.
 *
 * `--no-renames` because rename detection names only the destination of a
 * staged rename: without it the source path looks unstaged and the Changes tab
 * offers a one-click revert that cannot restore it.
 */
export async function getStagedPaths(repoPath: string): Promise<Set<string>> {
  const stdout = await runGit(repoPath, [
    '-c',
    'core.quotepath=false',
    'diff',
    '--name-only',
    '--cached',
    '--no-renames',
  ]);
  return new Set(stdout.split('\n').filter(Boolean));
}

/** True when HEAD holds a file or a link at this path; a folder has no text of its own. */
export async function existsInHead(repoPath: string, filePath: string): Promise<boolean> {
  // One `<mode> <type> <object>\t<path>` entry each, the path unquoted.
  const stdout = await runGit(repoPath, ['ls-tree', '-z', 'HEAD', '--', filePath]);
  return stdout.split('\0').some((entry) => {
    const path = entry.slice(entry.indexOf('\t') + 1);
    return path === filePath && entry.split(' ')[1] === 'blob';
  });
}

/**
 * Drops every change to one file — staged and unstaged alike — leaving it as
 * HEAD has it. A path absent from HEAD has no HEAD state to return to, so it
 * leaves the index and the worktree entirely.
 *
 * `git restore <path>` is NOT a substitute: it rewrites the worktree from the
 * index, so it does nothing to a file that was just staged and fails outright
 * on an untracked one.
 */
export async function discardWorkItemFileChanges(
  repoPath: string,
  filePath: string
): Promise<void> {
  await revertFiles(new LocalExecutionContext({ root: repoPath }), [filePath]);
}

/** Stages one file — "Apply All" in the diff viewer. */
export async function stageWorkItemFile(repoPath: string, filePath: string): Promise<void> {
  const ctx = new LocalExecutionContext({ root: repoPath });
  assertInsideCheckout(ctx, filePath);
  await stageFiles(ctx, [filePath]);
}

/**
 * One-click discard for a single changed file in the owner Changes tab.
 * Files with staged changes are rejected — the row's revert icon promises to
 * throw away what the row shows, and on a partially staged file a HEAD restore
 * would also silently drop staged work the row never mentioned. The UI hides
 * the revert icon for staged files; this re-check is the server-side
 * guarantee. Callers that mean to drop staged work too call
 * discardWorkItemFileChanges directly.
 */
export async function revertWorkItemFile(repoPath: string, filePath: string): Promise<void> {
  const ctx = new LocalExecutionContext({ root: repoPath });
  assertInsideCheckout(ctx, filePath);

  // One turn for the check and the discard: a stage of this file under way is seen, not dropped.
  await queueIndexOp(ctx, async () => {
    const staged = await getStagedPaths(repoPath);
    if (staged.has(filePath)) {
      throw new Error(
        `revertWorkItemFile: ${filePath} has staged changes — revert would be partial`
      );
    }
    await revertFilesInTurn(ctx, [filePath]);
  });
}
