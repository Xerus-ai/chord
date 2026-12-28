import { z } from 'zod';

/** The workspace a procedure works in: its project id and its own id. */
const workspace = [z.string(), z.string()] as const;
const workspaceArgs = z.tuple([...workspace]);
const fileArgs = z.tuple([...workspace, z.string()]);
const filesArgs = z.tuple([...workspace, z.array(z.string())]);

const remote = z.strictObject({ name: z.string(), url: z.string() });

const head = z.strictObject({ kind: z.literal('head') });
const staged = z.strictObject({ kind: z.literal('staged') });
const branch = z.strictObject({
  kind: z.literal('branch'),
  branch: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('local'), branch: z.string(), remote: remote.optional() }),
    z.strictObject({ type: z.literal('remote'), branch: z.string(), remote }),
  ]),
});
const commit = z.strictObject({ kind: z.literal('commit'), sha: z.string() });
const tag = z.strictObject({ kind: z.literal('tag'), name: z.string() });

const gitObjectRef = z.discriminatedUnion('kind', [branch, commit, tag]);
const gitRef = z.discriminatedUnion('kind', [head, staged, branch, commit, tag]);
const mergeBaseRange = z.strictObject({ base: gitObjectRef, head: gitObjectRef });

/** `rpc.git`, the procedures of `working-tree-procedures.ts` included. */
export const gitArgSchemas = {
  getFullStatus: workspaceArgs,
  getStatus: workspaceArgs,
  listIgnoredPaths: workspaceArgs,
  getStagedChanges: workspaceArgs,
  getUnstagedChanges: workspaceArgs,
  getCurrentBranch: workspaceArgs,
  getChangedFiles: z.tuple([...workspace, z.union([gitRef, mergeBaseRange])]),
  getFileAtHead: fileArgs,
  getFileAtRef: z.tuple([...workspace, z.string(), z.string()]),
  getFileAtIndex: fileArgs,
  getFileDiff: z.tuple([...workspace, z.string(), gitRef.optional()]),
  stageFile: fileArgs,
  stageFiles: filesArgs,
  stageAllFiles: workspaceArgs,
  unstageFile: fileArgs,
  unstageFiles: filesArgs,
  unstageAllFiles: workspaceArgs,
  revertFile: fileArgs,
  revertFiles: filesArgs,
  revertAllFiles: workspaceArgs,
  commit: z.tuple([...workspace, z.string()]),
  push: z.tuple([...workspace, z.string()]),
  publishBranch: z.tuple([...workspace, z.string(), z.string()]),
  pull: workspaceArgs,
  softReset: workspaceArgs,
  getLog: z.tuple([
    ...workspace,
    z.number().optional(),
    z.number().optional(),
    z.number().optional(),
    z.string().optional(),
    gitObjectRef.optional(),
    gitObjectRef.optional(),
  ]),
  getLatestCommit: workspaceArgs,
  getCommitFiles: z.tuple([...workspace, z.string()]),
  getCommitFileDiff: z.tuple([...workspace, z.string(), z.string()]),
};
