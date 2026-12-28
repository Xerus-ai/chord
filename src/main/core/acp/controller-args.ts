import { z } from 'zod';

export const acpArgSchemas = {
  respondToPermission: z.tuple([
    z.strictObject({ workItemId: z.string(), requestId: z.string(), optionId: z.string() }),
  ]),
  respondToQuestion: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      requestId: z.string(),
      answers: z.record(z.string(), z.array(z.string())).nullable(),
    }),
  ]),
  cancelSession: z.tuple([z.string()]),
  respondToPlan: z.tuple([
    z.strictObject({
      workItemId: z.string(),
      artifactId: z.string(),
      planItemId: z.string(),
      action: z.enum(['approve', 'reject', 'adjust']),
      feedback: z.string().optional(),
    }),
  ]),
  getSessionStatus: z.tuple([z.string()]),
};
