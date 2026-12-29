import { z } from 'zod';

const createRepositoryParamsSchema = z.strictObject({
  name: z.string(),
  owner: z.string(),
  description: z.string().optional(),
  isPrivate: z.boolean().optional(),
  visibility: z.enum(['public', 'private']).optional(),
});
export type CreateRepositoryParams = z.infer<typeof createRepositoryParamsSchema>;

const initializeProjectParamsSchema = z.strictObject({
  targetPath: z.string(),
  name: z.string(),
  description: z.string().optional(),
  connectionId: z.string().optional(),
});
export type InitializeProjectParams = z.infer<typeof initializeProjectParamsSchema>;

const createNewProjectParamsSchema = z.strictObject({
  name: z.string(),
  owner: z.string(),
  isPrivate: z.boolean(),
  description: z.string().optional(),
});
export type CreateNewProjectParams = z.infer<typeof createNewProjectParamsSchema>;

export const githubArgSchemas = {
  getStatus: z.tuple([]),
  getNeedsYouPullRequests: z.tuple([]),
  auth: z.tuple([]),
  connectOAuth: z.tuple([]),
  authCancel: z.tuple([]),
  isAuthenticated: z.tuple([]),
  logout: z.tuple([]),
  getUser: z.tuple([]),
  storeToken: z.tuple([z.string()]),
  getRepositories: z.tuple([]),
  getOwners: z.tuple([]),
  createRepository: z.tuple([createRepositoryParamsSchema]),
  deleteRepository: z.tuple([z.string(), z.string()]),
  validateRepoName: z.tuple([z.string(), z.string().optional()]),
  checkRepositoryExists: z.tuple([z.string(), z.string()]),
  cloneRepository: z.tuple([z.string(), z.string(), z.string().optional()]),
  initializeProject: z.tuple([initializeProjectParamsSchema]),
  createNewProject: z.tuple([createNewProjectParamsSchema]),
};
