import { z } from 'zod';

/** The workspace a procedure works in: its project id and its own id. */
const workspace = [z.string(), z.string()] as const;
const pathArgs = z.tuple([...workspace, z.string()]);

export const filesArgSchemas = {
  listFiles: z.tuple([
    ...workspace,
    z.string(),
    z
      .strictObject({
        recursive: z.boolean().optional(),
        includeHidden: z.boolean().optional(),
        filter: z.string().optional(),
        maxEntries: z.number().optional(),
        timeBudgetMs: z.number().optional(),
      })
      .optional(),
  ]),
  readFile: z.tuple([...workspace, z.string(), z.number().optional()]),
  writeFile: z.tuple([...workspace, z.string(), z.string()]),
  removeFile: pathArgs,
  readImage: pathArgs,
  searchFiles: z.tuple([
    ...workspace,
    z.string(),
    z
      .strictObject({
        pattern: z.string().optional(),
        filePattern: z.string().optional(),
        maxResults: z.number().optional(),
        caseSensitive: z.boolean().optional(),
        fileExtensions: z.array(z.string()).optional(),
      })
      .optional(),
  ]),
  statFile: pathArgs,
  fileExists: pathArgs,
  watchSetPaths: z.tuple([...workspace, z.array(z.string()), z.string().optional()]),
  watchStop: z.tuple([...workspace, z.string().optional()]),
};
