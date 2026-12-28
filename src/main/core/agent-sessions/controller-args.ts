import { z } from 'zod';

const sessionId = z.tuple([z.string()]);
const workItemId = z.tuple([z.string()]);
const sessionArgs = z.tuple([z.strictObject({ sessionId: z.string() })]);

/** `rpc.agentSessions`, the composer's `chatControlProcedures` included. */
export const agentSessionsArgSchemas = {
  listRunningWorkItemIds: z.tuple([]),
  listRunningSessions: z.tuple([]),
  listPendingInputSessions: z.tuple([]),
  setChatPermissionMode: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      mode: z.string().nullable(),
      sessionId: z.string().optional(),
    }),
  ]),
  getChatPermissionMode: z.tuple([
    z.strictObject({ workItemId: z.string(), sessionId: z.string().optional() }),
  ]),
  setChatSessionConfig: z.tuple([
    z.strictObject({
      sessionId: z.string(),
      model: z.string().nullable().optional(),
      effort: z.string().nullable().optional(),
      fast: z.boolean().optional(),
    }),
  ]),
  getTelemetry: sessionArgs,
  getChatSessionConfig: sessionArgs,
  getAll: workItemId,
  getRowSummaries: workItemId,
  create: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      kind: z.enum(['chat', 'terminal']),
      agentProviderId: z.string().optional(),
      communication: z.enum(['acp', 'pty']).optional(),
      externalSessionId: z.string().optional(),
      title: z.string().optional(),
      worktreeId: z.string().optional(),
    }),
  ]),
  createShellTerminal: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      shell: z.string(),
      worktreeId: z.string().optional(),
    }),
  ]),
  createTerminal: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      agentProviderId: z.string().optional(),
      resumeExternalSessionId: z.string().optional(),
      worktreeId: z.string().optional(),
    }),
  ]),
  resume: sessionId,
  markDone: sessionId,
  update: z.tuple([
    z.strictObject({
      id: z.string(),
      title: z.string().optional(),
      status: z.string().optional(),
      externalSessionId: z.string().optional(),
    }),
  ]),
  remove: sessionId,
  touch: sessionId,
};
