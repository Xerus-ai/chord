import { z } from 'zod';
import { pageTextEditSchema, pageThemeSchema } from '@shared/artifact-frame-messages';

export const artifactPagesArgSchemas = {
  prepare: z.tuple([z.strictObject({ artifactId: z.string(), theme: pageThemeSchema })]),
  prepareRepoFile: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      filePath: z.string(),
      worktreeId: z.string().optional(),
      theme: pageThemeSchema,
    }),
  ]),
  prepareVersion: z.tuple([
    z.strictObject({
      artifactId: z.string(),
      versionId: z.string(),
      content: z.string(),
      theme: pageThemeSchema,
    }),
  ]),
  prepareCloud: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      artifactId: z.string(),
      versionId: z.string().optional(),
      theme: pageThemeSchema,
    }),
  ]),
  prepareEmbeddedMdx: z.tuple([
    z.strictObject({ filePath: z.string(), workItemId: z.string(), theme: pageThemeSchema }),
  ]),
  commitTextEdit: z.tuple([pageTextEditSchema]),
};
