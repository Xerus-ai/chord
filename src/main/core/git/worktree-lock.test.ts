import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { createScratchCheckout } from './impl/scratch-checkout';
import { withWorktreeLock } from './worktree-lock';

describe('withWorktreeLock', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'worktree-lock-'));
  });
  afterEach(() => removeDirSync(root));

  // The folder's own path is a key no linked worktree of the repository shares: two lanes would
  // be made at once, each taking the folder or branch the other just found free.
  it('runs nothing when git cannot say which repository a checkout belongs to', async () => {
    const checkout = createScratchCheckout();
    try {
      writeFileSync(checkout.file('.git/config'), '[broken');
      let ran = false;
      await expect(
        withWorktreeLock({ repoPaths: [checkout.repo] }, async () => {
          ran = true;
        })
      ).rejects.toThrow(/bad config/);
      expect(ran).toBe(false);
    } finally {
      checkout.dispose();
    }
  });

  it.each(['missing', 'plain'])(
    'leaves a %s folder for the work itself to report',
    async (name) => {
      mkdirSync(join(root, 'plain'));
      const run = async () => 'ran';
      expect(await withWorktreeLock({ repoPaths: [join(root, name)] }, run)).toBe('ran');
    }
  );
});
