import { beforeEach, describe, expect, it, vi } from 'vitest';

/** New work starts with the default agent; one stored before Chord stopped running it cannot. */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { db } = await import('@main/db/client');
const { appSettings } = await import('@main/db/schema');
const { SettingsStore } = await import('./settings-service');
const { readDefaultAgent } = await import('./default-agent');

const store = (value: string) =>
  db
    .insert(appSettings)
    .values({ key: 'defaultAgent', value: JSON.stringify(value) })
    .run();

describe('readDefaultAgent', () => {
  beforeEach(() => {
    db.delete(appSettings).run();
  });

  it('is Claude Code when the stored default is an agent Chord no longer runs', async () => {
    store('gemini');
    expect(await readDefaultAgent(new SettingsStore())).toBe('claude');
  });

  it('is the stored default otherwise', async () => {
    store('codex');
    expect(await readDefaultAgent(new SettingsStore())).toBe('codex');
  });
});
