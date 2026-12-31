import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import type { IExecutionContext } from '@main/core/execution-context/types';
import { LocalFileSystem } from '@main/core/fs/impl/local-fs';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { readUntrackedAdditions } from './untracked-additions';

// Another host opens a file through a link, so a link with no target fails as
// a deleted file does. Git keeps the link as one line: none would be a false
// number in the Changes total (devstation-eu3h.1).
describe('readUntrackedAdditions for a file on another host', () => {
  let folder: string;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chord-untracked-additions-'));
  });

  afterEach(() => {
    removeDirSync(folder);
  });

  it('does not count a file it cannot find as no lines', async () => {
    const local = new LocalExecutionContext({ root: folder });
    const remote: IExecutionContext = {
      root: folder,
      supportsLocalSpawn: false,
      exec: (...args) => local.exec(...args),
      execStreaming: (...args) => local.execStreaming(...args),
      dispose: () => local.dispose(),
    };

    await expect(
      readUntrackedAdditions(remote, new LocalFileSystem(folder), 'dangling')
    ).rejects.toThrow('not found');
  });
});
