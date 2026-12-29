import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  batchFileInvocation,
  isWindowsBatchFile,
} from '@main/core/execution-context/windows-batch';
import { log } from '@main/lib/logger';
import { buildExternalToolEnv } from '@main/utils/childProcessEnv';
import { findInstalledCommand } from '../check-command';

/** One way to open a folder on Windows: a program and its arguments, never a shell line. */
export type WindowsLaunch = {
  /** A program name, looked up on PATH. */
  program: string;
  args: (path: string) => string[];
  /**
   * The program is a Store app execution alias. Its file cannot be read like
   * other files, so it is started by name instead of looked up.
   */
  appAlias?: boolean;
  /** Start in the opened folder. The program must take the folder from there. */
  inTarget?: boolean;
};

/**
 * Starts `file` and resolves once it runs. An editor may stay in the
 * foreground until its window closes, so its exit is logged, not waited for.
 */
function startProgram(file: string, args: string[], cwd: string): Promise<void> {
  const batch = isWindowsBatchFile(file);
  const invocation = batch ? batchFileInvocation(file, args) : { file, args };
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.file, invocation.args, {
      cwd,
      env: buildExternalToolEnv(),
      stdio: 'ignore',
      // A program Chord starts itself must outlive Chord. A batch launcher only
      // hands over to the editor: it keeps a console, hidden, since without one
      // every console program it runs would open a window of its own.
      detached: !batch,
      windowsHide: batch,
      windowsVerbatimArguments: batch,
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
    child.once('exit', (code) => {
      if (code) log.info('open in: program exited with a code', { file, code });
    });
  });
}

/**
 * Opens `target` with the first of `launches` that is installed. No shell
 * reads the path. Windows looks for a bare program name in the working folder
 * before PATH, so programs are started by the full path found on PATH, and
 * from the home folder unless the launch needs the target as its folder.
 */
export async function launchOnWindows(
  label: string,
  launches: WindowsLaunch[],
  target: string
): Promise<void> {
  if (!(await stat(target)).isDirectory()) throw new Error(`Not a folder: ${target}`);
  let lastError: unknown = null;
  for (const launch of launches) {
    const file = launch.appAlias ? launch.program : await findInstalledCommand(launch.program);
    if (file === null) continue;
    try {
      await startProgram(file, launch.args(target), launch.inTarget ? target : homedir());
      return;
    } catch (error) {
      log.warn('open in: program did not start', { file, error: String(error) });
      lastError = error;
    }
  }
  if (lastError !== null) throw lastError;
  const programs = launches.map((launch) => launch.program).join(', ');
  throw new Error(`${label} is not installed: found none of ${programs} on PATH`);
}
