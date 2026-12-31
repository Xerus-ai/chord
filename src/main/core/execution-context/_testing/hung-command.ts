import { vi } from 'vitest';
import { LocalExecutionContext } from '../local-execution-context';

/**
 * Makes the next local command that `matches` one that never ends: a real
 * process, in that command's own working folder and under its own time limit
 * and signal, as a git on a drive that stopped answering. `cutLimitTo`
 * shortens a limit the command has, so a test need not sit it out; a command
 * without one still never ends.
 */
export function hangNextCommand(
  matches: (args: string[]) => boolean,
  opts: { cutLimitTo?: number } = {}
): { started: Promise<{ limit: number | undefined }>; end: () => void } {
  const ending = new AbortController();
  const exec = LocalExecutionContext.prototype.exec;
  const started = new Promise<{ limit: number | undefined }>((resolve) => {
    const spy = vi.spyOn(LocalExecutionContext.prototype, 'exec');
    spy.mockImplementation(function (
      this: LocalExecutionContext,
      command,
      args = [],
      options = {}
    ) {
      if (!matches(args)) return exec.call(this, command, args, options);
      spy.mockRestore();
      resolve({ limit: options.timeout });
      return exec.call(this, process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        ...options,
        timeout: options.timeout && (opts.cutLimitTo ?? options.timeout),
        signal: options.signal ? AbortSignal.any([options.signal, ending.signal]) : ending.signal,
      });
    });
  });
  return { started, end: () => ending.abort() };
}
