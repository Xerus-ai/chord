import { z } from 'zod';
import { AGENT_PROVIDER_IDS, type AgentProviderId } from '@shared/agent-provider-registry';
import { createRPCController } from '@shared/ipc/rpc';
import { err, ok } from '@shared/result';
import { getAgentControlCatalog, refreshAgentControlCatalog } from './catalog-service';

const catalogArgs = z.tuple([
  z.strictObject({ providerId: z.enum(AGENT_PROVIDER_IDS), sessionId: z.string().optional() }),
]);

export const agentCatalogController = createRPCController(
  {
    get: async (args: { providerId: AgentProviderId; sessionId?: string }) => {
      try {
        return ok(await getAgentControlCatalog(args.providerId, args.sessionId));
      } catch (e) {
        return err({ type: 'probe_failed' as const, message: String(e) });
      }
    },
    refresh: async (args: { providerId: AgentProviderId; sessionId?: string }) => {
      try {
        return ok(await refreshAgentControlCatalog(args.providerId, args.sessionId));
      } catch (e) {
        return err({ type: 'probe_failed' as const, message: String(e) });
      }
    },
  },
  {
    get: catalogArgs,
    refresh: catalogArgs,
  }
);
