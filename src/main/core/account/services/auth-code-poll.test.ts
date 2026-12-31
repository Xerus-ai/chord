import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeServers, startServer } from '../_testing/sign-in-servers';

/**
 * When the wait for the browser gives up on the sign-in server, and when it must not. The bugs
 * these catch: a dead server that looked like a slow person for five minutes, and a wait that a
 * passing failure, a shared rate limit or a laptop's sleep would end.
 *
 * Real HTTP on loopback, with the poll's limits at a tenth of their length. The real length is
 * held by `workos-auth-service.test.ts`.
 */
vi.mock('electron', () => ({ app: {} }));

const { ACCOUNT_CONFIG } = await import('../config');
const { POLL_LIMITS, pollForAuthCode } = await import('./auth-code-poll');
const { AuthServerUnreachable, describeSignInFailure, SignInCancelled } = await import(
  './sign-in-errors'
);

const LIMITS = {
  intervalMs: POLL_LIMITS.intervalMs / 10,
  requestTimeoutMs: POLL_LIMITS.requestTimeoutMs / 10,
  unreachableAfterMs: POLL_LIMITS.unreachableAfterMs / 10,
  unreachableAfterFailures: POLL_LIMITS.unreachableAfterFailures,
  sleptAfterMs: POLL_LIMITS.sleptAfterMs,
};

/** Answers each request with the next [status, body]; the last one repeats. Counts them. */
async function answering(...answers: [number, string][]): Promise<{ count: () => number }> {
  let requests = 0;
  ACCOUNT_CONFIG.authServer.baseUrl = await startServer((_req, res) => {
    const [status, body] = answers[Math.min(requests, answers.length - 1)]!;
    requests += 1;
    res.statusCode = status;
    res.end(body);
  });
  return { count: () => requests };
}

const attempts: AbortController[] = [];

/** Polls until it ends; settles to the code or the error. */
function poll(limits = LIMITS): Promise<unknown> {
  const attempt = new AbortController();
  attempts.push(attempt);
  return pollForAuthCode('state-1', attempt.signal, limits).catch((error: unknown) => error);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const orStillWaiting = (outcome: Promise<unknown>, ms: number) =>
  Promise.race([outcome, pause(ms).then(() => 'still waiting')]);

afterEach(async () => {
  vi.useRealTimers();
  for (const attempt of attempts.splice(0)) attempt.abort(new SignInCancelled());
  await closeServers();
});

const FAILS: [number, string] = [503, ''];
const NO_CODE_YET: [number, string] = [200, '{"code":null}'];
const TOO_MANY: [number, string] = [429, '{"error":"Too many requests"}'];

describe('gives up on a server that does not answer', () => {
  it('whose address fetch refuses', async () => {
    ACCOUNT_CONFIG.authServer.baseUrl = 'http://127.0.0.1:9';
    expect(await orStillWaiting(poll(), 3_000)).toBeInstanceOf(AuthServerUnreachable);
  });

  it('that accepts the request and says nothing', async () => {
    ACCOUNT_CONFIG.authServer.baseUrl = await startServer(() => {});
    // Its failures come furthest apart: a sleep limit under that gap would restart each count.
    const limits = { ...LIMITS, sleptAfterMs: POLL_LIMITS.sleptAfterMs / 10 };
    expect(await orStillWaiting(poll(limits), 4_000)).toBeInstanceOf(AuthServerUnreachable);
  });

  it('that answers every request with 503', async () => {
    await answering(FAILS);
    const error = await orStillWaiting(poll(), 3_000);
    expect(error).toBeInstanceOf(AuthServerUnreachable);
    // the log is where to tell a broken server from a missing network
    expect(
      describeSignInFailure(error as InstanceType<typeof AuthServerUnreachable>)
    ).toMatchObject({ cause: { status: 503 } });
  });

  // A hotel or airport network answers every address with its own page.
  it('whose answers are a web page', async () => {
    await answering([200, '<html>Log in to the Wi-Fi</html>']);
    expect(await orStillWaiting(poll(), 3_000)).toBeInstanceOf(AuthServerUnreachable);
  });
});

describe('keeps waiting', () => {
  it.each([
    ['when an answer without a code comes between failures', NO_CODE_YET],
    ['when a 429 comes between failures: the server is up', TOO_MANY],
  ])('%s', async (_name, answer) => {
    const turns = Array.from({ length: 10 }, () => [FAILS, FAILS, answer]).flat();
    const { count } = await answering(...turns, NO_CODE_YET);
    expect(await orStillWaiting(poll(), 2_000)).toBe('still waiting');
    expect(count()).toBeGreaterThan(3);
  });

  it('when most of the failing time was the laptop asleep', async () => {
    const { count } = await answering(FAILS, FAILS, FAILS, NO_CODE_YET);
    vi.useFakeTimers({ toFake: ['Date'] });
    const outcome = poll();
    await vi.waitFor(() => expect(count()).toBe(2), { interval: 10 });
    await pause(50); // its answer is in, and the next request is not out
    vi.setSystemTime(Date.now() + 60_000);
    expect(await orStillWaiting(outcome, 1_000)).toBe('still waiting');
    expect(count()).toBeGreaterThan(3);
  });
});

// The lid closed on a request: it fails on waking, and two more while the network comes back.
it('a sleep inside a request is not failing time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  let requests = 0;
  ACCOUNT_CONFIG.authServer.baseUrl = await startServer((_req, res) => {
    requests += 1;
    if (requests === 1) vi.setSystemTime(Date.now() + 60_000);
    res.statusCode = requests <= 3 ? 503 : 200;
    res.end('{"code":"code-1"}');
  });
  expect(await orStillWaiting(poll(), 3_000)).toBe('code-1');
});

it('ends with the code once the browser brought it', async () => {
  await answering(NO_CODE_YET, FAILS, [200, '{"code":"code-1"}']);
  expect(await orStillWaiting(poll(), 3_000)).toBe('code-1');
});

// The caller tells a cancel from a failure by the error alone.
it.each([
  ['between two requests', NO_CODE_YET],
  ['during a request', null],
])('a cancel %s rejects with that cancel', async (_name, answer) => {
  let requests = 0;
  ACCOUNT_CONFIG.authServer.baseUrl = await startServer((_req, res) => {
    requests += 1;
    if (answer) res.end(answer[1]);
  });
  // A request left to its own timeout would keep the cancel waiting for longer than the test does.
  const outcome = poll({ ...LIMITS, requestTimeoutMs: 5_000 });
  await vi.waitFor(() => expect(requests).toBe(1), { interval: 5 });
  await pause(50); // an answer is in by now, and the next request is not out
  const cancel = new SignInCancelled();
  attempts[0]!.abort(cancel);
  expect(await orStillWaiting(outcome, 1_000)).toBe(cancel);
  expect(requests).toBe(1);
});
