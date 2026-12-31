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
