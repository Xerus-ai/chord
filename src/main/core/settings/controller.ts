import { z } from 'zod';
import { createRPCController } from '@/shared/ipc/rpc';
import { APP_SETTINGS_SCHEMA_MAP } from './schema';
import { INTERNAL_SETTINGS_KEYS } from './settings-registry';
import {
  AppSettingsKeys,
  appSettingsService,
  type AppSettings,
  type AppSettingsKey,
} from './settings-service';

const settingsKeySchema = z.enum(AppSettingsKeys);

/** The value is checked by its key's own schema, so an error names the field that is wrong. */
const updateArgs = z.tuple([settingsKeySchema, z.unknown()]).transform(([key, value], ctx) => {
  const parsed = APP_SETTINGS_SCHEMA_MAP[key].safeParse(value);
  if (parsed.success) return [key, parsed.data] satisfies [AppSettingsKey, unknown];
  for (const issue of parsed.error.issues) {
    ctx.addIssue({ code: 'custom', message: issue.message, path: [1, ...issue.path] });
  }
  return z.NEVER;
});

/** The renderer writes preferences only; main keeps the internal keys (devstation-mg6u.98). */
function preference(key: AppSettingsKey): void {
  if (INTERNAL_SETTINGS_KEYS.has(key)) {
    throw new Error(`settings key ${key} is kept by main and cannot be written from the renderer`);
  }
}

export const appSettingsController = createRPCController(
  {
    get: <T extends AppSettingsKey>(key: T): Promise<AppSettings[T]> => appSettingsService.get(key),

    getAll: (): Promise<AppSettings> => appSettingsService.getAll(),

    getWithMeta: <T extends AppSettingsKey>(
      key: T
    ): Promise<{
      value: AppSettings[T];
      defaults: AppSettings[T];
      overrides: Partial<AppSettings[T]>;
    }> => appSettingsService.getWithMeta(key),

    update: async <T extends AppSettingsKey>(key: T, value: AppSettings[T]): Promise<void> => {
      preference(key);
      await appSettingsService.update(key, value);
    },

    reset: async <T extends AppSettingsKey>(key: T): Promise<void> => {
      preference(key);
      await appSettingsService.reset(key);
    },

    resetField: async <T extends AppSettingsKey>(key: T, field: string): Promise<void> => {
      preference(key);
      await appSettingsService.resetField(key, field as keyof AppSettings[T]);
    },
  },
  {
    get: z.tuple([settingsKeySchema]),
    getAll: z.tuple([]),
    getWithMeta: z.tuple([settingsKeySchema]),
    update: updateArgs,
    reset: z.tuple([settingsKeySchema]),
    resetField: z.tuple([settingsKeySchema, z.string()]),
  }
);
