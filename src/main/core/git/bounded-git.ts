import type { ExecOptions } from '@main/core/execution-context/types';

/**
 * How long a git command may hold a checkout's index queue. Hooks run inside a
 * commit or checkout, and filters inside an add; they may lint or test for
 * minutes, but one that never ends must not hold every other stage, discard
 * and checkpoint of the lane with it.
 */
export const QUEUED_TIMEOUT_MS = 5 * 60_000;

/** How long after its time limit a command that has not ended is given up on. */
const GIVE_UP_AFTER_MS = 5_000;

/**
 * A time limit for a command that holds a queue. `timeout` stops git and waits
 * until it let go of the index lock; the signal is for a host that has no
 * child to stop (SSH honours only the signal), or a git that does not end.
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
