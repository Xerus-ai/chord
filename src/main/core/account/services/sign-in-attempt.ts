import { SignInCancelled } from './sign-in-errors';

/**
 * The one sign-in main runs at a time, whoever asked for it. Until the browser is done it can be
 * ended, and its caller gets `SignInCancelled`. Once it is landing it goes on, and what comes
 * after waits for it, so the tokens and profiles of two sign-ins never mix.
 */
export class SignInAttempt<T> {
  private latest: { controller: AbortController; done: Promise<T> } | null = null;

  constructor(private readonly run: (signal: AbortSignal) => Promise<T>) {}

  /** Starts a sign-in in place of the one still waiting for the browser. */
  start(): Promise<T> {
    const previousEnded = this.end();
    const controller = new AbortController();
    const done = previousEnded.then(() => {
      controller.signal.throwIfAborted();
      return this.run(controller.signal);
    });
    this.latest = { controller, done };
    return done;
  }

  cancel(): void {
    this.latest?.controller.abort(new SignInCancelled());
  }

  /** Cancels, and waits until nothing of the sign-in is still being written. */
  async end(): Promise<void> {
    const { latest } = this;
    this.cancel();
    await Promise.allSettled([latest?.done]);
  }
}
