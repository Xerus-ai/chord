import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '_testing', 'exit-together.cjs');
/** Ten rounds take about 30 s. A crash can also stop in the C runtime's assert dialog. */
const RUN_TIMEOUT_MS = 100_000;

function runScript(): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT], { timeout: RUN_TIMEOUT_MS });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.once('error', reject);
    child.once('close', (exitCode) => resolve({ exitCode, output }));
  });
}

/**
 * node-pty 1.1.0 gives every Windows terminal its own exit thread, and those threads changed one
 * shared list without a lock (`src/win/conpty.cc`): two terminals that exited at the same moment
 * could end the whole process without a message, Chord's main process or a test worker
 * (devstation-tv8n.285). `patches/node-pty@1.1.0.patch` adds the lock. Red here after an install
 * means the patch is gone, or node-pty runs from its prebuilt binary (`pnpm run rebuild`).
 */
describe('terminals that exit at the same moment', () => {
  it.runIf(process.platform === 'win32')(
    'leave the process that started them running',
    async () => {
      const { exitCode, output } = await runScript();

      // 3 is node-pty's own failed assert, 3221225477 an access violation, 3221226356 a broken heap.
      expect(exitCode, output).toBe(0);
      expect(output).toContain('every terminal exited');
    },
    RUN_TIMEOUT_MS + 10_000
  );
});
