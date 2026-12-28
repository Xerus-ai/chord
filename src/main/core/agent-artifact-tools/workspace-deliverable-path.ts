import { relativeInside } from '@main/utils/path-containment';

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
 */
export function isWorkspaceDeliverablePath(filePath: string, cwd: string): boolean {
  if (isAgentMachinery(filePath)) return false;
  return Boolean(relativeInside(cwd, filePath));
}

function isAgentMachinery(filePath: string): boolean {
  const normalized = `/${filePath.replace(/\\/g, '/').toLowerCase()}/`;
  return normalized.includes('/.claude/') || normalized.includes('/.chord/plans/');
}
