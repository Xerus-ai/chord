import { z } from 'zod';

export const chatMessagesArgSchemas = {
  getMessages: z.tuple([
    z.string(),
    z
      .strictObject({ sessionId: z.string().optional(), withoutTurns: z.boolean().optional() })
      .optional(),
  ]),
  getMessage: z.tuple([z.string(), z.string()]),
  getFirstHumanMessage: z.tuple([z.string()]),
  searchAll: z.tuple([z.strictObject({ query: z.string(), limit: z.number().optional() })]),
  sendToAgent: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      content: z.string(),
      senderName: z.string().optional(),
      sessionId: z.string().optional(),
      agentProviderId: z.string().optional(),
    }),
  ]),
  postToThread: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      sessionId: z.string(),
      content: z.string(),
      senderName: z.string().optional(),
    }),
  ]),
  getTimelineTurns: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      afterTimestamp: z.number().optional(),
      sessionId: z.string().optional(),
      worktreeId: z.string().optional(),
    }),
  ]),
  stopAgent: z.tuple([z.string(), z.strictObject({ sessionId: z.string().optional() }).optional()]),
};
