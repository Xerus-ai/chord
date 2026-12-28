import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * "Open in" on Linux, through the real controller and shell against a stub
 * editor that writes down its arguments. `electron` is the test keychain, the
 * database real SQLite.
 */
vi.mock('electron', () => import('@main/core/account/_testing/test-keychain-electron'));

vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const { appController } = await import('../controller');

describe.runIf(process.platform === 'linux')('openIn on Linux', () => {
  let base: string;
  let savedPath: string | undefined;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'chord-open-in-'));
    savedPath = process.env.PATH;
  });
  afterEach(() => {
    process.env.PATH = savedPath;
    rmSync(base, { recursive: true, force: true });
  });

  it.each(['a b', "it's", 'cost$&more', "a$'b", 'a$`b', '$(touch pwned)'])(
    'hands a folder named %j to the editor as one argument',
    async (name) => {
      const bin = join(base, 'bin');
      const out = join(base, 'out');
      const folder = join(base, name);
      mkdirSync(bin);
      mkdirSync(folder);
      writeFileSync(join(bin, 'code'), `#!/bin/sh\nprintf '%s\\0' "$@" > '${out}'\n`, {
        mode: 0o755,
      });
      process.env.PATH = `${bin}${delimiter}${savedPath ?? ''}`;

      expect(await appController.openIn({ app: 'vscode', path: folder })).toEqual({
        success: true,
      });
      expect(readFileSync(out, 'utf8').split('\0').slice(0, -1)).toEqual([folder]);
    }
  );
});
