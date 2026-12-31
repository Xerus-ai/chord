/**
 * The `repos`, `work_items` and `agent_sessions` rows as RPC returns them. The tables are main's
 * (`schema-work-items.ts`, which says what each column means); the shapes are written out here so
 * the renderer never imports main, and shared-row-shapes.test.ts holds the two equal.
 */

export interface RepoRow {
  id: string;
  path: string;
  alias: string;
  addedAt: number;
  archivedAt: number | null;
  icon: string | null;
}

export interface WorkItemRow {
  id: string;
  name: string;
  status: string;
  prNumber: number | null;
  prUrl: string | null;
  repoId: string | null;
  repoPath: string;
  repoAlias: string | null;
  branchName: string | null;
  provisionStatus: string;
  provisionError: string | null;
  effort: string | null;
  model: string | null;
  agentProvider: string | null;
  sharedWith: string | null;
  sharingLevel: string | null;
  cloudId: string | null;
  syncedAt: number | null;
  ownerAccountId: string | null;
  cloudVersion: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AgentSessionRow {
  id: string;
  workItemId: string;
  kind: string;
  agentProviderId: string | null;
  shell: string | null;
  communication: string;
  externalSessionId: string | null;
  title: string | null;
  cwd: string | null;
  status: string;
  respawnCount: number;
  provisionStatus: string;
  lastTurnStatus: string | null;
  lastTurnStatusAt: number | null;
  model: string | null;
  worktreeId: string | null;
  createdAt: number;
  lastActiveAt: number;
}
