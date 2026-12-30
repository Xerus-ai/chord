import { setTimeout as sleep } from 'node:timers/promises';
import { ACCOUNT_CONFIG } from '../config';
import { AuthServerUnreachable, SignInTimedOut } from './sign-in-errors';

export const POLL_LIMITS = {
  intervalMs: 1_500,
  requestTimeoutMs: 3_000,
  // The server is unreachable once it has failed for this long and this often: the time alone
  // would end the wait on two failures of a slow network.
  unreachableAfterMs: 8_000,
  unreachableAfterFailures: 3,
  // One turn of the poll takes 4.5 s at most, so a longer gap means the machine slept.
  sleptAfterMs: 10_000,
};

/** Asks once. Null while the browser is not done; throws when the server gave no usable answer. */
async function askForAuthCode(
  state: string,
  signal: AbortSignal,
  timeoutMs: number
): Promise<string | null> {
  const { baseUrl } = ACCOUNT_CONFIG.authServer;
  const res = await fetch(`${baseUrl}/auth/poll?state=${encodeURIComponent(state)}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
  // The limit is per address, which an office shares: the server is up, and the next turn may pass.
  if (res.status === 429) return null;
  if (!res.ok) {
    throw Object.assign(new Error(`the sign-in server answered ${res.status}`), {
      status: res.status,
    });
  }
  const { code } = (await res.json()) as { code: string | null };
  return code;
}

/**
 * Waits for the code the browser brings to the sign-in server for `state`. Ends with the code,
 * with `SignInTimedOut`, with `AuthServerUnreachable` when the server stops answering, or with
 * an abort error soon after `signal` is aborted.
 */
export async function pollForAuthCode(
  state: string,
  signal: AbortSignal,
  limits = POLL_LIMITS
): Promise<string> {
  const deadline = Date.now() + ACCOUNT_CONFIG.authServer.authTimeoutMs;
  let failures = 0;
  let failingSince = 0;
  let lastFailureAt = 0;

  while (Date.now() < deadline) {
    const askedAt = Date.now();
    try {
      const code = await askForAuthCode(state, signal, limits.requestTimeoutMs);
      if (code) return code;
      failures = 0;
    } catch (error) {
      signal.throwIfAborted();
      const failedAt = Date.now();
      // Time asleep is not failing time, whether the machine slept in this request or before it.
      const sleptInRequest = failedAt - askedAt > limits.sleptAfterMs;
      const sleptBefore = askedAt - lastFailureAt > limits.sleptAfterMs;
      if (failures === 0 || sleptInRequest || sleptBefore) {
        failures = 0;
        failingSince = sleptInRequest ? failedAt : askedAt;
      }
      failures += 1;
      lastFailureAt = failedAt;
      if (
        failures >= limits.unreachableAfterFailures &&
        lastFailureAt - failingSince >= limits.unreachableAfterMs
      ) {
        throw new AuthServerUnreachable(error);
      }
    }
    await sleep(limits.intervalMs, undefined, { signal });
  }
  throw new SignInTimedOut();
}
