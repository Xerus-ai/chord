/**
 * Why a sign-in ended without a session. The message is written for the person and is shown to
 * them as it is; what was caught is the `cause`, for the log alone (`describeSignInFailure`).
 */
export class SignInError extends Error {
  override name = 'SignInError';
}

/** The person cancelled it, signed out, or started another sign-in. Not a failure. */
export class SignInCancelled extends SignInError {
  override name = 'SignInCancelled';

  constructor() {
    super('Sign-in was cancelled.');
  }
}

export class AuthServerUnreachable extends SignInError {
  override name = 'AuthServerUnreachable';

  constructor(cause: unknown) {
    super(
      "Chord's sign-in server is not answering. Check your connection, then try again in a moment.",
      { cause }
    );
  }
}

export class SignInTimedOut extends SignInError {
  override name = 'SignInTimedOut';

  constructor() {
    super('Sign-in was not finished in your browser in time. Try again.');
  }
}

const LOGGED_CAUSE_FIELDS = ['name', 'code', 'status', 'requestID'] as const;

/**
 * A failed sign-in for the log. Only named fields of what was caught: an error from WorkOS also
 * carries its whole answer, which can hold a pending authentication token and the person's
 * profile. A failed `fetch` keeps its reason (ECONNREFUSED) one cause further down.
 */
export function describeSignInFailure(error: SignInError): Record<string, unknown> {
  const described: Record<string, unknown> = { failure: error.name, message: error.message };
  let caught = error.cause;
  for (const key of ['cause', 'reason']) {
    if (!(caught instanceof Error)) break;
    const fields = caught as Error & Record<string, unknown>;
    described[key] = Object.fromEntries(
      LOGGED_CAUSE_FIELDS.filter((field) => fields[field] !== undefined).map((field) => [
        field,
        fields[field],
      ])
    );
    caught = caught.cause;
  }
  return described;
}
