import { z } from 'zod';

const skillIdArgs = z.tuple([z.strictObject({ skillId: z.string() })]);

export const skillsArgSchemas = {
  getCatalog: z.tuple([]),
  refreshCatalog: z.tuple([]),
  install: skillIdArgs,
  uninstall: skillIdArgs,
  getDetail: skillIdArgs,
  listProviderCommands: z.tuple([
    z.strictObject({
      providerId: z.string(),
      workItemId: z.string().optional(),
      worktreeId: z.string().optional(),
    }),
  ]),
  getDetectedAgents: z.tuple([]),
  create: z.tuple([
    z.strictObject({
      name: z.string(),
      description: z.string(),
      content: z.string().optional(),
    }),
  ]),
};
