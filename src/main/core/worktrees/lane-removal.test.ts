import { describe, expect, it } from 'vitest';
import { isLaneClosed, whileRemovingLanes } from './lane-removal';

/** Two removals can overlap on one lane: an Archive still running when Delete is asked for. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

const lane = (id: string) => ({ id, archivedAt: null });

describe('a lane being removed', () => {
  it('stays closed until the last of two overlapping removals ends', async () => {
    const archive = gate();
    const deletion = gate();
    const archiving = whileRemovingLanes(['a'], () => archive.opened);
    const deleting = whileRemovingLanes(['a', 'b'], () => deletion.opened);
    expect([isLaneClosed(lane('a')), isLaneClosed(lane('b'))]).toEqual([true, true]);
    expect(isLaneClosed(lane('c'))).toBe(false);

    archive.open();
    await archiving;
    expect(isLaneClosed(lane('a'))).toBe(true);

    deletion.open();
    await deleting;
    expect([isLaneClosed(lane('a')), isLaneClosed(lane('b'))]).toEqual([false, false]);
  });

  it('opens again when its removal fails, and the failure reaches the caller', async () => {
    const failing = whileRemovingLanes(['a'], () => Promise.reject(new Error('folder held')));
    expect(isLaneClosed(lane('a'))).toBe(true);
    await expect(failing).rejects.toThrow('folder held');
    expect(isLaneClosed(lane('a'))).toBe(false);
  });

  it('is closed for good once it is archived', () => {
    expect(isLaneClosed({ id: 'a', archivedAt: 1 })).toBe(true);
  });
});
