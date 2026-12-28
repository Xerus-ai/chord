import { z } from 'zod';
import { createRPCController } from '@shared/ipc/rpc';
import { submitFeedback, type FeedbackAttachment } from './feedback-service';

export const feedbackController = createRPCController(
  {
    submitFeedback: (args: { content: string; attachments?: FeedbackAttachment[] }) =>
      submitFeedback({ content: args.content, attachments: args.attachments ?? [] }),
  },
  {
    submitFeedback: z.tuple([
      z.strictObject({
        content: z.string(),
        attachments: z
          .array(
            z.strictObject({
              fileName: z.string(),
              mimeType: z.string(),
              data: z.instanceof(ArrayBuffer),
            })
          )
          .optional(),
      }),
    ]),
  }
);
