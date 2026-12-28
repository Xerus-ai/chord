import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Chord's own skills folder: every skill Chord creates or installs lives here. */
export const SKILLS_ROOT = path.join(os.homedir(), '.agentskills');
export const CHORD_META = path.join(SKILLS_ROOT, '.chord');
export const CATALOG_INDEX_PATH = path.join(CHORD_META, 'catalog-index.json');

/** `~/.agentskills/<skillId>`: the folder Chord writes and deletes for that skill. */
export function resolveManagedSkillDir(skillId: string): string {
  return path.join(SKILLS_ROOT, skillId);
}

/** Whether anything, even a dangling link, sits at `entryPath`. */
export async function pathEntryExists(entryPath: string): Promise<boolean> {
  try {
    await fs.promises.lstat(entryPath);
    return true;
  } catch (error) {
    // ENOTDIR: a parent of `entryPath` is a file, so nothing can be there.
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}
