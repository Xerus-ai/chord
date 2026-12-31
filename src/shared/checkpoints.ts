/**
 * A `checkpoints` row as RPC returns it. The table is main's (`schema-checkpoints.ts`);
 * shared-row-shapes.test.ts holds the two equal.
 */
export interface CheckpointRow {
  id: string;
  workItemId: string;
  /** Null for a safety checkpoint taken before a revert: it belongs to no turn. */
  turnId: string | null;
  sessionId: string | null;
  commitSha: string;
  gitRef: string;
  trigger: string;
  branchName: string | null;
  worktreeId: string | null;
  createdAt: number;
}
