import { describe, expect, it } from 'vitest';
import { SignInAttempt } from './sign-in-attempt';

/**
 * One sign-in at a time. The bugs these catch: two sign-ins polling side by side, a cancel that
 * reaches the wrong one, and two people's sessions written over each other.
 */

/** A sign-in the test drives: it waits for the browser until told to land, then until told to end. */
function drivenSignIns() {
  const started: string[] = [];
  const running: { landed: boolean; finish: (who: string) => void }[] = [];
  const attempt = new SignInAttempt<string>((signal) => {
    started.push(`sign-in ${started.length + 1}`);
    return new Promise<string>((resolve, reject) => {
      const self = { landed: false, finish: resolve };
      running.push(self);
      // Once it is landing nothing looks at the signal, as in signInWithWorkOS.
      signal.addEventListener('abort', () => {
        if (!self.landed) reject(signal.reason as Error);
      });
    });
  });
  return { attempt, started, running };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => value,
    (error: Error) => error.name
  );
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const orPending = async (promise: Promise<unknown>) =>
  Promise.race([promise, nextTurn().then(() => 'pending')]);

describe('SignInAttempt', () => {
  it('a second sign-in ends the first, and cancel then ends the second', async () => {
    const { attempt, started } = drivenSignIns();
    const first = outcome(attempt.start());
    await nextTurn();
    const second = outcome(attempt.start());
    expect(await first).toBe('SignInCancelled');
    await nextTurn();
    expect(started).toHaveLength(2);
    expect(await orPending(second)).toBe('pending');

    attempt.cancel();
    expect(await second).toBe('SignInCancelled');
  });

  it('a sign-in that is landing finishes before the next one starts', async () => {
    const { attempt, started, running } = drivenSignIns();
    const first = outcome(attempt.start());
    await nextTurn();
    running[0]!.landed = true;
    const second = outcome(attempt.start());
    await nextTurn();
    expect(started).toHaveLength(1);

    running[0]!.finish('ada');
    expect(await first).toBe('ada');
    await nextTurn();
    expect(started).toHaveLength(2);
    running[1]!.finish('grace');
    expect(await second).toBe('grace');
  });

  it('a sign-in cancelled while it waits its turn never starts', async () => {
    const { attempt, started, running } = drivenSignIns();
    const first = outcome(attempt.start());
    await nextTurn();
    running[0]!.landed = true;
    const second = outcome(attempt.start());
    attempt.cancel();
    running[0]!.finish('ada');
    expect(await first).toBe('ada');
    expect(await second).toBe('SignInCancelled');
    expect(started).toHaveLength(1);
  });

  it('a cancel with nothing waiting does not end the next sign-in', async () => {
    const { attempt, running } = drivenSignIns();
    attempt.cancel();
    const next = outcome(attempt.start());
    await nextTurn();
    running[0]!.finish('ada');
    expect(await next).toBe('ada');
    attempt.cancel();
    const after = outcome(attempt.start());
    await nextTurn();
    expect(await orPending(after)).toBe('pending');
  });
});
