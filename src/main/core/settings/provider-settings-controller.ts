import { z } from 'zod';
import { createRPCController } from '@/shared/ipc/rpc';
import type { ProviderCustomConfig } from '@shared/app-settings';
import { providerOverrideSettings } from './provider-settings-service';
import { providerCustomConfigEntrySchema } from './schema';

/** The stored entry's shape, where a key it does not name is an error, not dropped. */
const configArg = z.strictObject(providerCustomConfigEntrySchema.shape);

export const providerSettingsController = createRPCController(
  {
    getAll: (): Promise<Record<string, ProviderCustomConfig>> => providerOverrideSettings.getAll(),

    getItem: (id: string): Promise<ProviderCustomConfig | undefined> =>
      providerOverrideSettings.getItem(id),

    getItemWithMeta: (
      id: string
    ): Promise<{
      value: ProviderCustomConfig;
      defaults: ProviderCustomConfig;
      overrides: Partial<ProviderCustomConfig>;
    } | null> => providerOverrideSettings.getItemWithMeta(id),

    updateItem: (id: string, config: Partial<ProviderCustomConfig>): Promise<void> =>
      providerOverrideSettings.updateItem(id, config),

    resetItem: (id: string): Promise<void> => providerOverrideSettings.resetItem(id),

    resetAll: (): Promise<void> => providerOverrideSettings.resetAll(),
  },
  {
    getAll: z.tuple([]),
    getItem: z.tuple([z.string()]),
    getItemWithMeta: z.tuple([z.string()]),
    updateItem: z.tuple([z.string(), configArg]),
    resetItem: z.tuple([z.string()]),
    resetAll: z.tuple([]),
  }
);
