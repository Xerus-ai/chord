// Errors a planted defect threw where no test could catch them (devstation-zb8y.3).

/** How the message of one begins; run.mjs reads it. */
export const ESCAPED_FROM = 'escaped a test in ';

// What vitest calls an error that a test file left uncaught: node's worker, then the browser's page.
// A worker that died has another type, and no test file with it.
const ESCAPED = new Set(['Uncaught Exception', 'Unhandled Rejection', 'Error']);

/** Makes each one an Error that names its test file, before Stryker crashes on printing it. */
export function nameEscapedErrors(state) {
  const catchError = state.catchError.bind(state);
  state.catchError = (error, type) => {
    const file = error?.VITEST_TEST_PATH;
    if (!ESCAPED.has(type) || !file) return catchError(error, type);
    return catchError(new Error(`${ESCAPED_FROM}${file}: ${error.message}`), type);
  };
}
