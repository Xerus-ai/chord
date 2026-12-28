import { relativeInside, resolveRealTarget } from '@main/utils/path-containment';

/**
 * Whether a file inside an agent session is a work-item deliverable at all.
 *
 * Only files inside the session workspace qualify. The agent also writes
 * machinery outside it — most notably its own plan-mode draft
 * (`~/.claude/plans/<random-name>.md`) — and anything under a `.claude`
 * directory or Chord's own `.chord/plans` record is machinery even when it
 * sits inside the workspace. The publish tool and the document-write
 * recorder apply the same rule, so a file the agent cannot publish never
 * turns up as an "Add to artifacts" chip either.
 *
 * Both hold for the path as named and for where its links lead: a link in the
 * workspace does not make a file elsewhere a deliverable.
 */
export function isWorkspaceDeliverablePath(filePath: string, cwd: string): boolean {
  if (!isDeliverableIn(cwd, filePath)) return false;
  const realFile = resolveRealTarget(filePath);
  const realCwd = resolveRealTarget(cwd);
  return realFile !== null && realCwd !== null && isDeliverableIn(realCwd, realFile);
}

function isDeliverableIn(cwd: string, filePath: string): boolean {
  const relative = relativeInside(cwd, filePath);
  return relative !== null && relative !== '' && !isAgentMachinery(relative);
}

/** Judged below the workspace: a Claude worktree itself sits under `.claude/worktrees`. */
function isAgentMachinery(relativePath: string): boolean {
  const normalized = `/${relativePath.replace(/\\/g, '/').toLowerCase()}/`;
  return normalized.includes('/.claude/') || normalized.includes('/.chord/plans/');
}
