import { z } from 'zod';
import { createRPCController } from '@shared/ipc/rpc';
import { openRouterService } from './openrouter-service';
import { generateTeamPulse } from './team-pulse-generator';

export const openRouterController = createRPCController(
  {
    saveKey: async (apiKey: string) => {
      if (!apiKey) return { success: false, error: 'An OpenRouter API key is required.' };
      return openRouterService.saveKey(apiKey);
    },

    checkConnection: async () => openRouterService.checkConnection(),

    clearKey: async () => openRouterService.clearKey(),

    generateTeamPulse: async (args: { orgId: string }) => generateTeamPulse(args.orgId),
  },
  {
    saveKey: z.tuple([z.string()]),
    checkConnection: z.tuple([]),
    clearKey: z.tuple([]),
    // The id becomes a path segment of a sync-server URL.
    generateTeamPulse: z.tuple([z.strictObject({ orgId: z.string().regex(/^[\w-]+$/) })]),
  }
);
