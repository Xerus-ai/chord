import { createHash, randomBytes } from 'crypto';
import { WorkOS } from '@workos-inc/node';
import { app, shell } from 'electron';
import { withAbort } from '@shared/result';
import { log } from '@main/lib/logger';
import { ACCOUNT_CONFIG } from '../config';
import { pollForAuthCode } from './auth-code-poll';
import { accountCredentialStore } from './credential-store';
import { copyFreshLoginUrl } from './fresh-login-url';
import { SignInError } from './sign-in-errors';

export interface WorkOSUser {
  userId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  orgId: string | null;
}

export interface WorkOSTokens {
  accessToken: string;
  refreshToken: string;
}

interface PendingAuth {
  state: string;
  resolve: (url: URL) => void;
  reject: (error: Error) => void;
}

let pendingAuth: PendingAuth | null = null;

const workos = new WorkOS({ clientId: ACCOUNT_CONFIG.workos.clientId });

export function registerProtocolHandler(): void {
  if (process.defaultApp) {
    app.setAsDefaultProtocolClient('chord', process.execPath, ['--']);
  } else {
    app.setAsDefaultProtocolClient('chord');
  }
}

export function handleProtocolUrl(url: string): void {
  try {
    const parsed = new URL(url);
    if (parsed.pathname === '/auth/callback' || parsed.pathname === '//auth/callback') {
      if (pendingAuth) {
        pendingAuth.resolve(parsed);
        pendingAuth = null;
      }
    }
  } catch (err) {
    log.error('Failed to parse protocol URL:', err);
    if (pendingAuth) {
      pendingAuth.reject(new Error(`Invalid protocol URL: ${url}`));
      pendingAuth = null;
    }
  }
}

/**
 * Runs one step of a sign-in. A cancel ends it at once, whatever the step is still doing; any
 * other failure is said as `failure`, unless the step already threw words of its own.
 */
async function runSignInStep<T>(
  step: () => Promise<T>,
  signal: AbortSignal,
  failure: string
): Promise<T> {
  signal.throwIfAborted();
  try {
    return await withAbort(step(), signal);
  } catch (cause) {
    signal.throwIfAborted();
    if (cause instanceof SignInError) throw cause;
    throw new SignInError(failure, { cause });
  }
}

function generatePKCE(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

/**
 * Signs in through the browser. Aborting `signal` with a `SignInCancelled` rejects with it and
 * stores nothing, until WorkOS has exchanged the code: from then on the sign-in lands.
 */
export async function signInWithWorkOS(
  signal: AbortSignal
): Promise<{ user: WorkOSUser; tokens: WorkOSTokens }> {
  const { clientId, redirectUri } = ACCOUNT_CONFIG.workos;
  const state = randomBytes(16).toString('hex');
  const { codeVerifier, codeChallenge } = generatePKCE();

  const authorizationUrl = workos.userManagement.getAuthorizationUrl({
    clientId,
    redirectUri,
    state,
    provider: 'authkit',
    codeChallenge,
    codeChallengeMethod: 'S256',
  });

  await runSignInStep(
    () =>
      process.env.CHORD_FORCE_FRESH_LOGIN
        ? copyFreshLoginUrl(authorizationUrl)
        : shell.openExternal(authorizationUrl),
    signal,
    'Chord could not open your browser to sign in. Try again.'
  );

  const code = await runSignInStep(
    () => pollForAuthCode(state, signal),
    signal,
    'Chord could not hear back from your browser. Try again.'
  );

  const authResponse = await runSignInStep(
    () => workos.userManagement.authenticateWithCode({ clientId, code, codeVerifier }),
    signal,
    'Chord could not finish signing you in. Try again.'
  );

  const { accessToken, refreshToken, user } = authResponse;

  const tokens: WorkOSTokens = {
    accessToken,
    refreshToken: refreshToken ?? '',
  };

  await accountCredentialStore.set(accessToken);

  const workosUser: WorkOSUser = {
    userId: user.id,
    email: user.email,
    name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || null,
    avatarUrl: user.profilePictureUrl ?? null,
    orgId: authResponse.organizationId ?? null,
  };

  return { user: workosUser, tokens };
}

export async function refreshWorkOSToken(refreshToken: string): Promise<WorkOSTokens> {
  const { clientId } = ACCOUNT_CONFIG.workos;

  const response = await workos.userManagement.authenticateWithRefreshToken({
    clientId,
    refreshToken,
  });

  const tokens: WorkOSTokens = {
    accessToken: response.accessToken,
    refreshToken: response.refreshToken ?? refreshToken,
  };

  await accountCredentialStore.set(response.accessToken);
  return tokens;
}
