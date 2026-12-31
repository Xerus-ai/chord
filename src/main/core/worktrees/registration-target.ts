import { resolveDefaultBaseRef } from '@main/core/repo-config/resolve-lane-base';
import type { WorkItemWorktreeRow } from '@main/db/schema-work-items';

/**
 * The branch a lane merges into, for its registration. A lane from before
 * target refs were kept takes its repository's default, and a clone that never
 * recorded that asks its remote. Registrations are asked for by polls, every
 * few seconds, and a remote that does not answer takes seconds to a minute: so
 * it is asked at most every half minute. Nothing else about a failed
 * registration is remembered (devstation-i3y5.50).
 */
const ASK_REMOTE_AGAIN_MS = 30_000;
const unansweredAtByRepoPath = new Map<string, number>();

export async function resolveRegistrationTarget(
  row: WorkItemWorktreeRow,
  repoPath: string
): Promise<string> {
  if (row.targetRef) return row.targetRef;
  const unansweredAt = unansweredAtByRepoPath.get(repoPath);
  const askRemote = unansweredAt === undefined || Date.now() - unansweredAt >= ASK_REMOTE_AGAIN_MS;
  const resolved = await resolveDefaultBaseRef(repoPath, undefined, askRemote);
  if (resolved.success) return resolved.data;
  if (askRemote && resolved.error.type === 'remote_default_unknown') {
    unansweredAtByRepoPath.set(repoPath, Date.now());
  }
  throw new Error(resolved.error.message);
}
