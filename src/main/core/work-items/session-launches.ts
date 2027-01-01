import { withTimeout } from '@shared/result';
import { log } from '@main/lib/logger';

/** An agent that never answers, or an approval window left open, must not hold a stop for good. */
const STOP_WAIT_MS = 10_000;

/**
 * Agents being launched: started, but not registered as running yet
 * (`active-sessions.ts`). A checkout removal waits for these too, because a
 * launch can already have a process in the folder. Resolves to whether the
 * launch got as far as a running agent.
 */
const launches = new Map<string, Promise<boolean>>();

/** Records `launch` until it settles, and hands it back. */
export function trackSessionLaunch<T>(sessionId: string, launch: Promise<T>): Promise<T> {
  const launched = launch.then(
    () => true,
    () => false
  );
  launches.set(sessionId, launched);
  void launched.then(() => {
    if (launches.get(sessionId) === launched) launches.delete(sessionId);
  });
  return launch;
}

export function getSessionLaunch(sessionId: string): Promise<boolean> | undefined {
  return launches.get(sessionId);
}

/**
 * What a stop does before it looks for a session to end: waits until the launch
 * has registered one or failed. One that outlasts the wait is ended by its
 * starter when it comes up.
 */
export async function waitForLaunchBeforeStop(sessionId: string): Promise<void> {
  const launch = launches.get(sessionId);
  if (!launch) return;
  await withTimeout(launch, STOP_WAIT_MS).catch((error: unknown) => {
    log.warn('session-launches: the stop no longer waits for the launch', {
      sessionId,
      error: String(error),
    });
  });
}
