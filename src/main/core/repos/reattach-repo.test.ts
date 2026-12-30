import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '@main/db/client';
import { repos } from '@main/db/schema-work-items';
import { reposController } from './controller';

/**
 * Adding a folder Chord already knows (devstation-eu3h.5). `repos.path` is
 * unique and an archived repository keeps its row, so a plain insert threw:
 * someone who archived their only repository could never add it back.
 */
vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

let folder = '';

async function add(alias: string): Promise<string> {
  const result = await reposController.create({ path: folder, alias });
  if (!result.success) throw new Error(result.error.message);
  return result.data.repo.id;
}

async function listed(): Promise<{ id: string; alias: string }[]> {
  const result = await reposController.getAll();
  if (!result.success) throw new Error('getAll failed');
  return result.data.repos.map(({ id, alias }) => ({ id, alias }));
}

beforeEach(async () => {
  await db.delete(repos);
  folder = await mkdtemp(join(tmpdir(), 'chord-reattach-'));
  execFileSync('git', ['init', '--quiet', folder]);
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it('brings an archived repository back, as the same one, when its folder is added again', async () => {
  const id = await add('app');
  await reposController.setArchived({ id, archived: true });
  expect(await listed()).toEqual([]);

  expect(await add('app')).toBe(id);
  expect(await listed()).toEqual([{ id, alias: 'app' }]);
});

it('keeps the one repository, and the name it has, when its folder is added twice', async () => {
  const id = await add('my name for it');
  expect(await add('app')).toBe(id);
  expect(await listed()).toEqual([{ id, alias: 'my name for it' }]);
});
