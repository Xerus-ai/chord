import { z } from 'zod';
import { TICKET_PROVIDERS } from '@shared/work-item-ticket';

/** Shape only: `validateCreateWorkItemRequest` refuses what does not fit together. */
const createWorkItemArgsSchema = z.strictObject({
  id: z.string().optional(),
  name: z.string(),
  repoId: z.string().optional(),
  repoPath: z.string().optional(),
  repoAlias: z.string().optional(),
  baseRef: z.string().optional(),
  existingBranch: z.string().optional(),
  pullRequest: z
    .strictObject({
      number: z.number(),
      headRef: z.string(),
      headOwner: z.string(),
      headCloneUrl: z.string().nullable(),
      maintainerCanModify: z.boolean(),
      baseRemote: z.string(),
    })
    .optional(),
  trackRemoteBranch: z.strictObject({ remote: z.string(), branch: z.string() }).optional(),
  ticket: z
    .strictObject({
      provider: z.enum(TICKET_PROVIDERS),
      id: z.string(),
      url: z.string().nullable(),
      title: z.string().nullable(),
    })
    .optional(),
  status: z.string().optional(),
  agentProvider: z.string().optional(),
});

const updateWorkItemArgsSchema = z.strictObject({
  id: z.string(),
  name: z.string().optional(),
  status: z.string().optional(),
  agentProvider: z.string().optional(),
  effort: z.string().optional(),
  model: z.string().nullable().optional(),
  branchName: z.string().optional(),
  prNumber: z.number().nullable().optional(),
  prUrl: z.string().nullable().optional(),
});

const workItemId = z.string();
const filePath = z.string();
/** The lane's checkout; the primary's when omitted. */
const worktreeId = z.string().optional();

const laneArgs = z.tuple([workItemId, worktreeId]);
const laneFileArgs = z.tuple([workItemId, filePath, worktreeId]);
const idsArgs = z.tuple([z.array(z.string())]);

export const workItemsArgSchemas = {
  getAll: z.tuple([]),
  create: z.tuple([createWorkItemArgsSchema]),
  previewBranchName: z.tuple([z.strictObject({ name: z.string(), workItemId })]),
  retryProvision: z.tuple([
    workItemId,
    z.strictObject({ allowLocalCopy: z.boolean().optional() }).optional(),
  ]),
  update: z.tuple([updateWorkItemArgsSchema]),
  remove: z.tuple([workItemId]),
  getGitStatus: laneArgs,
  revertFile: z.tuple([workItemId, filePath]),
  listRepoFiles: z.tuple([workItemId]),
  getGitLog: z.tuple([workItemId, z.number().optional(), worktreeId]),
  getGitBranchInfo: laneArgs,
  getPrInfo: laneArgs,
  getFileDiff: laneFileArgs,
  readRepoFile: laneFileArgs,
  writeRepoFile: z.tuple([workItemId, filePath, z.string(), worktreeId]),
  stageFile: laneFileArgs,
  restoreFile: laneFileArgs,
  getSidebarSummaries: idsArgs,
  getDashboardLinks: idsArgs,
  commitAndPush: z.tuple([workItemId, z.string(), worktreeId]),
  pushBranch: laneArgs,
};
