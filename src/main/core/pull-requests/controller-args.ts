import { z } from 'zod';

const pullRequestFiltersSchema = z.strictObject({
  status: z.enum(['open', 'closed', 'merged', 'all', 'not-open']).optional(),
  authorUserIds: z.array(z.string()).optional(),
  labelNames: z.array(z.string()).optional(),
  assigneeUserIds: z.array(z.string()).optional(),
});

const listOptionsSchema = z.strictObject({
  limit: z.number().optional(),
  offset: z.number().optional(),
  searchQuery: z.string().optional(),
  filters: pullRequestFiltersSchema.optional(),
  sort: z.enum(['newest', 'oldest', 'recently-updated']).optional(),
  repositoryUrl: z.string().optional(),
});

/** A project id. */
const projectArgs = z.tuple([z.string()]);
/** A work item id, and the lane's worktree id when it is not the primary. */
const laneArgs = z.tuple([z.string(), z.string().optional()]);
/** A repository URL and a PR number. */
const pullRequestArgs = z.tuple([z.string(), z.number()]);

export const pullRequestArgSchemas = {
  getPullRequestCheckout: z.tuple([
    z.strictObject({
      owner: z.string(),
      repo: z.string(),
      number: z.number(),
      repoId: z.string().nullable(),
    }),
  ]),
  searchAll: z.tuple([z.strictObject({ query: z.string(), limit: z.number().optional() })]),
  listPullRequests: z.tuple([z.string(), listOptionsSchema.optional()]),
  getFilterOptions: projectArgs,
  forceFullSyncPullRequests: projectArgs,
  syncPullRequests: projectArgs,
  refreshPullRequest: pullRequestArgs,
  syncChecks: z.tuple([z.string(), z.string()]),
  cancelSync: z.tuple([z.string()]),
  getChecksForWorkItem: laneArgs,
  syncChecksForWorkItem: laneArgs,
  getReviewsForWorkItem: laneArgs,
  syncReviewsForWorkItem: laneArgs,
  getLanePullRequests: z.tuple([z.string()]),
  createPullRequest: z.tuple([
    z.strictObject({
      repositoryUrl: z.string(),
      head: z.string(),
      base: z.string(),
      title: z.string(),
      body: z.string().optional(),
      draft: z.boolean(),
    }),
  ]),
  mergePullRequest: z.tuple([
    z.string(),
    z.number(),
    z.strictObject({
      strategy: z.enum(['merge', 'squash', 'rebase']),
      commitHeadOid: z.string().optional(),
    }),
  ]),
  markReadyForReview: pullRequestArgs,
  getPullRequestFiles: pullRequestArgs,
};
