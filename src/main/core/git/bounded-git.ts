import type { ExecOptions, IExecutionContext } from '@main/core/execution-context/types';

/**
 * How long a git command may hold a checkout's index queue. Hooks run inside a
 * commit or checkout, and filters inside an add; they may lint or test for
 * minutes, but one that never ends must not hold every other stage, discard
 * and checkpoint of the lane with it.
 */
export const QUEUED_TIMEOUT_MS = 5 * 60_000;

/**
 * How long git may take to answer from the local repository: a ref, a config
 * file. It takes milliseconds; on a drive that stopped answering it never ends,
 * and whoever asked would wait with it.
 */
export const LOCAL_READ_TIMEOUT_MS = 30_000;

/** How long after its time limit a command that has not ended is given up on. */
const GIVE_UP_AFTER_MS = 5_000;

/**
 * A time limit for a command that holds a queue. `timeout` stops git and waits
 * for it to exit, so it can let go of the index lock; a merge a pull started is
 * a process of its own and may finish later. The signal is for a host that has
 * no child to stop (SSH honours only the signal), or a git that does not end.
 */
export function within(limitMs: number): ExecOptions {
  return { timeout: limitMs, signal: AbortSignal.timeout(limitMs + GIVE_UP_AFTER_MS) };
}

function isTimeoutError(error: unknown): boolean {
  return (error as { name?: string } | undefined)?.name === 'TimeoutError';
}

/** Whether a command failed because it ran past its `within` limit. */
export function ranOutOfTime(error: unknown): boolean {
  const failure = error as { killed?: boolean; cause?: unknown } | undefined;
  return failure?.killed === true || isTimeoutError(error) || isTimeoutError(failure?.cause);
}

/**
 * For a read whose failure is an answer ("there is no such ref"): `answer`,
 * unless git never got to say so.
 */
export function unlessOutOfTime<T>(answer: T): (error: unknown) => T {
  return (error) => {
    if (ranOutOfTime(error)) throw error;
    return answer;
  };
}

/** `ctx` with that limit on each `exec`, for a queued operation that also reads. */
export function limited(ctx: IExecutionContext, limitMs = QUEUED_TIMEOUT_MS): IExecutionContext {
  return {
    root: ctx.root,
    supportsLocalSpawn: ctx.supportsLocalSpawn,
    exec: (command, args, opts) => ctx.exec(command, args, { ...within(limitMs), ...opts }),
    execStreaming: (...args) => ctx.execStreaming(...args),
    dispose: () => ctx.dispose(),
  };
}
