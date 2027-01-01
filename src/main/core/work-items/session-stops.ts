/**
 * Stops still running, so everyone who stops a session waits for the same end
 * of it, and a start waits for it too. `requests` counts who asked.
 */
const stops = new Map<string, { ended: Promise<void>; requests: number }>();

/** Joins the stop of this session that is running, else runs `end` as one. */
export function shareSessionStop(sessionId: string, end: () => Promise<void>): Promise<void> {
  const running = stops.get(sessionId);
  if (running) {
    running.requests += 1;
    return running.ended;
  }
  const ended = end().finally(() => stops.delete(sessionId));
  stops.set(sessionId, { ended, requests: 1 });
  return ended;
}

/** The end of the running stop, for one who waits for it without asking for a stop. */
export function getSessionStop(sessionId: string): Promise<void> | undefined {
  return stops.get(sessionId)?.ended;
}

/** Waits for the running stop; resolves to whether the session was stopped again meanwhile. */
export async function stoppedAgainWhileStopping(sessionId: string): Promise<boolean> {
  const stop = stops.get(sessionId);
  if (!stop) return false;
  const { requests } = stop;
  await stop.ended;
  return stop.requests > requests;
}
