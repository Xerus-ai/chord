import { execFile, type ExecFileOptions } from 'node:child_process';
import { promisify } from 'node:util';
import { log } from '@main/lib/logger';
import { killProcessTree } from './kill-process-tree';

const execFileAsync = promisify(execFile);

function abortError(signal: AbortSignal): Error {
  const error = new Error('The operation was aborted', { cause: signal.reason });
  return Object.assign(error, { name: 'AbortError', code: 'ABORT_ERR' });
}

/**
 * `execFile` for Windows, whose `timeout` and `signal` end every process under
 * the one it started. Node ends only that one, and `git` on a Windows PATH is
 * Git's launcher: the real git ran on, and made a commit reported as stopped.
 * It fails as `execFile` does: `killed` for the time limit, once the command is
 * gone, and an `AbortError` for the signal, at once.
 */
export function execFileTree(
  file: string,
  args: string[],
  options: Omit<ExecFileOptions, 'timeout' | 'signal'>,
  stop: { timeout?: number; signal: AbortSignal }
): Promise<{ stdout: string; stderr: string }> {
  const { timeout, signal } = stop;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError(signal));
    const running = execFileAsync(file, args, { ...options, encoding: 'utf8' });
    const { child } = running;
    let timedOut = false;

    const endTree = () => {
      if (child.pid === undefined) return;
      if (child.exitCode !== null) {
        // It ended by itself and its pid may be another process's by now: only let go of the
        // output that a process it left behind holds open.
        child.stdout?.destroy();
        child.stderr?.destroy();
        return;
      }
      killProcessTree(child.pid).catch((error: unknown) => {
        log.error('[exec] could not end a stopped command', { file, error: String(error) });
        reject(error);
      });
    };
    const onAbort = () => {
      endTree();
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = timeout
      ? setTimeout(() => {
          timedOut = true;
          endTree();
        }, timeout)
      : undefined;

    running
      .then(resolve, (error: unknown) =>
        // taskkill makes it exit with 1, which git also answers questions with.
        reject(timedOut ? Object.assign(error as Error, { killed: true, code: null }) : error)
      )
      .finally(() => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      });
  });
}
