import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { AppSettings, ProviderCustomConfig } from '@shared/app-settings';
import type { appSettingsSchema, providerCustomConfigEntrySchema } from './schema';

// The renderer edits settings by the shared shape, main validates them by the schema. A setting
// changed in one of the two only fails tsc here.
describe('the shared settings shapes', () => {
  it('match what the schemas parse to', () => {
    expectTypeOf<z.infer<typeof appSettingsSchema>>().toEqualTypeOf<AppSettings>();
    expectTypeOf<
      z.infer<typeof providerCustomConfigEntrySchema>
    >().toEqualTypeOf<ProviderCustomConfig>();
  });
});
