import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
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

  it('takes files of a workspace that itself sits under .claude, as Claude worktrees do', () => {
    const worktree = join(cwd, '.claude', 'worktrees', 'lane');
    mkdirSync(worktree, { recursive: true });
    expect(isWorkspaceDeliverablePath(join(worktree, 'notes.md'), worktree)).toBe(true);
    expect(isWorkspaceDeliverablePath(join(worktree, '.claude', 'a.md'), worktree)).toBe(false);
  });

  it('judges a linked folder by where it leads', () => {
    mkdirSync(join(root, 'elsewhere'));
    mkdirSync(join(cwd, 'docs'));
    symlinkSync(join(root, 'elsewhere'), join(cwd, 'out'), 'junction');
    symlinkSync(join(cwd, '.claude'), join(cwd, 'drafts'), 'junction');
    symlinkSync(join(cwd, 'docs'), join(cwd, 'notes'), 'junction');
    expect(isWorkspaceDeliverablePath(join(cwd, 'out', 'a.md'), cwd)).toBe(false);
    expect(isWorkspaceDeliverablePath(join(cwd, 'drafts', 'plans', 'a.md'), cwd)).toBe(false);
    expect(isWorkspaceDeliverablePath(join(cwd, 'notes', 'a.md'), cwd)).toBe(true);
  });

  it('answers for a path that cannot exist instead of throwing', () => {
    writeFileSync(join(root, 'plain.md'), '# A file, not a folder');
    expect(isWorkspaceDeliverablePath(join(root, 'plain.md', 'x.md'), cwd)).toBe(false);
  });

  it('takes a file in a workspace opened through a link', () => {
    const link = join(root, 'repo-link');
    symlinkSync(cwd, link, 'junction');
    expect(isWorkspaceDeliverablePath(join(link, 'new', 'a.md'), link)).toBe(true);
  });
});
