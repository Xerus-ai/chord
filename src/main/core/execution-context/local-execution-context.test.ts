import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { LocalExecutionContext } from './local-execution-context';

/**
 * A command run in a folder that no longer exists fails with ENOENT, which
 * Node words exactly like a missing program ("spawn git ENOENT"). A
 * repository whose folder was deleted read as "git is not installed"
 * (devstation-lq9d). The failure names the folder instead; a program that is
 * really missing still fails as it always did.
 */

const scratch = mkdtempSync(join(tmpdir(), 'chord-exec-root-'));
const gone = join(scratch, 'deleted-repo');

afterAll(() => {
  removeDirSync(scratch);
});

describe('LocalExecutionContext', () => {
  it('names the folder when exec runs in one that does not exist', async () => {
    const ctx = new LocalExecutionContext({ root: gone });

    await expect(ctx.exec(GIT_EXECUTABLE, ['--version'])).rejects.toThrow(
      `The folder ${gone} does not exist`
    );
  });

  it('names the folder when execStreaming runs in one that does not exist', async () => {
    const ctx = new LocalExecutionContext({ root: gone });

    await expect(ctx.execStreaming(GIT_EXECUTABLE, ['--version'], () => true)).rejects.toThrow(
      `The folder ${gone} does not exist`
    );
  });

  it('still fails with ENOENT when the program is missing and the folder exists', async () => {
    const ctx = new LocalExecutionContext({ root: scratch });

    await expect(ctx.exec('chord-no-such-program', [])).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('runs a command in a folder that exists', async () => {
    const ctx = new LocalExecutionContext({ root: scratch });

    const { stdout } = await ctx.exec(GIT_EXECUTABLE, ['--version']);

    expect(stdout).toMatch(/^git version /);
  });

  // Git for Windows puts a small launcher on the PATH that starts the real git. Ending only the
  // launcher let a commit Chord had reported as stopped be made seconds later (devstation-tv8n.281).
  describe.runIf(process.platform === 'win32')('a command that starts another process', () => {
    /** `cmd.exe`, waiting for a process that writes `file` after 1.5 s: ending it ends no child. */
    const launcherOf = (file: string): [string, string[]] => {
      writeFileSync(
        join(scratch, `${file}.cjs`),
        `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(file)}, ''), 1500);`
      );
      return ['cmd.exe', ['/d', '/c', process.execPath, `${file}.cjs`]];
    };
    const afterItWouldHaveWritten = () => new Promise((resolve) => setTimeout(resolve, 2_500));

    it('is stopped whole when its time runs out', async () => {
      const file = 'after-timeout';
      const ctx = new LocalExecutionContext({ root: scratch });

      await expect(ctx.exec(...launcherOf(file), { timeout: 500 })).rejects.toMatchObject({
        killed: true,
      });

      await afterItWouldHaveWritten();
      expect(existsSync(join(scratch, file))).toBe(false);
    });

    it('is stopped whole when its signal says so', async () => {
      const file = 'after-signal';
      const ctx = new LocalExecutionContext({ root: scratch });

      const signal = AbortSignal.timeout(500);
      await expect(ctx.exec(...launcherOf(file), { signal })).rejects.toMatchObject({
        name: 'AbortError',
        cause: { name: 'TimeoutError' },
      });

      await afterItWouldHaveWritten();
      expect(existsSync(join(scratch, file))).toBe(false);
    });
  });
});
