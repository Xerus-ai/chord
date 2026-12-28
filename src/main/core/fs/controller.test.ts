import { describe, expect, it, vi } from 'vitest';

/** The test keychain stands in for `electron`, which the controller's import graph reaches. */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  return electronWithTestKeychain();
});
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { filesController } = await import('./controller');

describe('filesController', () => {
  // Every other procedure names a file relative to the workspace and goes
  // through the provider's containment check; a copy from any path on the
  // machine has no place on this surface.
  it('offers workspace-relative procedures only', () => {
    expect(Object.keys(filesController).sort()).toEqual([
      'fileExists',
      'listFiles',
      'readFile',
      'readImage',
      'removeFile',
      'searchFiles',
      'statFile',
      'watchSetPaths',
      'watchStop',
      'writeFile',
    ]);
  });
});
