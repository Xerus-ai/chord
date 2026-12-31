import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '_testing', 'exit-together.cjs');
/** A run takes about 5 s. Without the lock one can also hang: an exit is never reported. */
const RUN_TIMEOUT_MS = 30_000;
/**
 * Each run ends 33 or 34 terminals and peaks at about 0.8 GB. `resize` and `close` crashed every
 * run in which a lock they need was missing, the exit threads' own included. `exits` is what
 * happens to a user, but only by chance: 10 runs without the lock crashed or hung in 10 of 12 tries
 * on 4 CPUs and in 6 of 10 on 2.
 */
const RUNS = { exits: 10, resize: 1, close: 1 };

function runScript(mode: string): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, mode], { timeout: RUN_TIMEOUT_MS });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.once('error', reject);
    child.once('close', (exitCode) => resolve({ exitCode, output }));
  });
}

/**
 * node-pty 1.1.0 gives every Windows terminal its own exit thread, and those threads changed one
 * shared list without a lock (`src/win/conpty.cc`): two terminals that exited at the same moment,
 * or one that exited while another was resized or closed, could end the whole process without a
 * message, Chord's main process or a test worker (devstation-tv8n.285).
 * `patches/node-pty@1.1.0.patch` adds the lock.
 *
 * Starting a terminal takes the lock too. No run without only that lock ever crashed, so these
 * tests do not show that it is needed.
 */
describe.runIf(process.platform === 'win32')('terminals that exit at the same moment', () => {
  it('run on the patched node-pty, not on the prebuilt binary it falls back to', () => {
    const { loadNativeModule } = createRequire(import.meta.url)('node-pty/lib/utils.js') as {
      loadNativeModule: (name: string) => { dir: string; module: { ptyHandlesLocked?: boolean } };
    };

    const { dir, module } = loadNativeModule('conpty');

    // Red: node-pty was not built here (`pnpm run rebuild`), or was built without the patch.
    expect(dir).toContain('build/Release');
    expect(module.ptyHandlesLocked).toBe(true);
  });

  it.each(['exits', 'resize', 'close'] as const)(
    'leave the process that started them running (%s)',
    async (mode) => {
      for (let run = 1; run <= RUNS[mode]; run += 1) {
        const { exitCode, output } = await runScript(mode);

        // 3 is node-pty's own failed assert, 3221225477 an access violation, null a run that hung.
        expect(exitCode, `run ${run}: ${output}`).toBe(0);
        expect(output).toContain('terminals ended as told');
      }
    },
    120_000
  );
});
