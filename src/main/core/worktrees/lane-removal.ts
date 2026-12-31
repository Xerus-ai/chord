/**
 * The lanes being archived or deleted right now. A removal stops the lane's
 * sessions first and records itself in the database last, so in between only
 * this says that the lane's folder is going away: no session may start in it,
 * and no read may register its workspace again (`workspace-bridge.ts`; the rail
 * keeps polling a lane while it goes, and a workspace opened now would outlive it).
 *
 * Kept in memory on purpose: a removal that dies with the app leaves a lane
 * that is still there, and still usable. Counted, because removals of one
 * lane can overlap (its work item is deleted while it is being archived).
 */
const removals = new Map<string, number>();

/** Runs `remove` with these lanes closed to new sessions and reads until it ends, however it ends. */
export async function whileRemovingLanes<T>(
  laneIds: readonly string[],
  remove: () => Promise<T>
): Promise<T> {
  for (const id of laneIds) removals.set(id, (removals.get(id) ?? 0) + 1);
  try {
    return await remove();
  } finally {
    for (const id of laneIds) {
      const left = (removals.get(id) ?? 0) - 1;
      if (left > 0) removals.set(id, left);
      else removals.delete(id);
    }
  }
}

/** Whether the lane's checkout is being taken away right now. */
export function isLaneBeingRemoved(laneId: string): boolean {
  return removals.has(laneId);
}

/** Whether nothing may start in the lane: it is archived, or being removed. */
export function isLaneClosed(lane: { id: string; archivedAt: number | null }): boolean {
  return lane.archivedAt !== null || isLaneBeingRemoved(lane.id);
}

/** The message reaches the user: a send refused for it shows it under the composer. */
export class LaneClosedError extends Error {
  constructor() {
    super("This session's worktree is archived or being removed, so nothing can start in it.");
    this.name = 'LaneClosedError';
  }
}
