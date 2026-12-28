import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { isWorkspaceDeliverablePath } from './workspace-deliverable-path';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'chord-deliverable-')));
const cwd = join(root, 'repo');
mkdirSync(join(cwd, '.claude', 'plans'), { recursive: true });

afterAll(() => removeDirSync(root));

describe('isWorkspaceDeliverablePath', () => {
  it('takes a file whose name starts with two dots', () => {
    expect(isWorkspaceDeliverablePath(join(cwd, '..notes.md'), cwd)).toBe(true);
    expect(isWorkspaceDeliverablePath(join(cwd, '..', 'notes.md'), cwd)).toBe(false);
  });

  it('refuses agent machinery however its folder is cased', () => {
    expect(isWorkspaceDeliverablePath(join(cwd, '.Claude', 'draft.md'), cwd)).toBe(false);
    expect(isWorkspaceDeliverablePath(join(cwd, '.Chord', 'Plans', 'plan.md'), cwd)).toBe(false);
  });
});
