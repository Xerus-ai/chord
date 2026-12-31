import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '_testing', 'exit-together.cjs');
/** The exits take about 25 s on 4 CPUs. A crash can also stop in the C runtime's assert dialog. */
const RUN_TIMEOUT_MS = 110_000;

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

  it.each(['exits', 'resize', 'kill'])(
    'leave the process that started them running (%s)',
    async (mode) => {
      const { exitCode, output } = await runScript(mode);

      // 3 is node-pty's own failed assert, 3221225477 an access violation, 3221226356 a broken heap.
      expect(exitCode, output).toBe(0);
      expect(output).toContain('every terminal exited');
    },
    RUN_TIMEOUT_MS + 10_000
  );
});
