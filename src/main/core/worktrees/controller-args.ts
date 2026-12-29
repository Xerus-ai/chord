import { z } from 'zod';

const worktreeId = z.tuple([z.string()]);
const workItemId = z.tuple([z.string()]);

export const worktreesArgSchemas = {
  list: z.tuple([
    z.string(),
    z.strictObject({ includeArchived: z.boolean().optional() }).optional(),
  ]),
  getProjectId: worktreeId,
  getCommittedChanges: worktreeId,
  create: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      title: z.string().optional(),
      baseBranch: z.string().optional(),
    }),
  ]),
  archive: z.tuple([
    z.strictObject({ worktreeId: z.string(), deleteBranch: z.boolean().optional() }),
  ]),
  restore: worktreeId,
  listArchived: workItemId,
  remove: worktreeId,
  setTitle: z.tuple([z.strictObject({ worktreeId: z.string(), title: z.string() })]),
  inspectArchive: worktreeId,
  retrySetup: worktreeId,
  getSetupLog: worktreeId,
  promoteToPrimary: worktreeId,
};
