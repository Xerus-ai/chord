/**
 * Agents being launched: started, but not registered as running yet
 * (`active-sessions.ts`). A checkout removal waits for these too, because a
 * launch can already have a process in the folder. Resolves to whether the
 * launch got as far as a running agent.
 */
const launches = new Map<string, Promise<boolean>>();

/** An agent that never answers, or an approval window left open, must not hold a stop for good. */
export const LAUNCH_WAIT_MS = 10_000;

/**
 * Records `launch` until it settles. The promise it returns settles once the record is gone, so
 * whoever awaits it can start the session again at once.
 */
export function trackSessionLaunch<T>(sessionId: string, launch: Promise<T>): Promise<T> {
  const tracked = launch.finally(() => launches.delete(sessionId));
  launches.set(
    sessionId,
    tracked.then(
      () => true,
      () => false
    )
  );
  return tracked;
}

export function getSessionLaunch(sessionId: string): Promise<boolean> | undefined {
  return launches.get(sessionId);
}
