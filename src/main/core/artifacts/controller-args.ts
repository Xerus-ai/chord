import { z } from 'zod';

const idArg = z.tuple([z.string()]);
const idArgs = z.tuple([z.strictObject({ id: z.string() })]);
const artifactIdArgs = z.tuple([z.strictObject({ artifactId: z.string() })]);
const commentIdArgs = z.tuple([z.strictObject({ commentId: z.string() })]);
const workItemIdArgs = z.tuple([z.strictObject({ workItemId: z.string() })]);

export const artifactsArgSchemas = {
  create: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      filePath: z.string(),
      name: z.string(),
      type: z.enum(['markdown', 'mdx', 'text', 'image', 'document', 'web', 'prototype']).optional(),
      content: z.string().optional(),
    }),
  ]),
  get: idArg,
  listByWorkItem: idArg,
  listRailSummary: idArg,
  searchAll: z.tuple([z.strictObject({ query: z.string(), limit: z.number().optional() })]),
  delete: idArgs,
  hasConfluencePage: idArgs,
  updateStatus: z.tuple([
    z.strictObject({
      id: z.string(),
      status: z.enum(['draft', 'in_review', 'approved', 'built']),
    }),
  ]),
  readFileContent: z.tuple([
    z.strictObject({ filePath: z.string(), workItemId: z.string().optional() }),
  ]),
  listComments: artifactIdArgs,
  addComment: z.tuple([
    z.strictObject({
      artifactId: z.string(),
      body: z.string(),
      parentCommentId: z.string().nullable().optional(),
      anchorKey: z.string().nullable().optional(),
      anchorText: z.string().nullable().optional(),
    }),
  ]),
  resolveComment: commentIdArgs,
  unresolveComment: commentIdArgs,
  listVersions: artifactIdArgs,
  watchFile: z.tuple([z.strictObject({ artifactId: z.string(), workItemId: z.string() })]),
  unwatchFile: artifactIdArgs,
  watchSourceDrift: workItemIdArgs,
  unwatchSourceDrift: workItemIdArgs,
  markSourcesReviewed: artifactIdArgs,
  saveVersion: z.tuple([
    z.strictObject({
      artifactId: z.string(),
      content: z.string(),
      trigger: z.enum(['manual', 'auto', 'agent_milestone']),
      label: z.string().optional(),
      baseVersion: z.number(),
    }),
  ]),
  restoreVersion: z.tuple([
    z.strictObject({ artifactId: z.string(), versionId: z.string(), baseVersion: z.number() }),
  ]),
};
