import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Chord's own skills folder: every skill Chord creates or installs lives here. */
export const SKILLS_ROOT = path.join(os.homedir(), '.agentskills');
export const CHORD_META = path.join(SKILLS_ROOT, '.chord');
export const CATALOG_INDEX_PATH = path.join(CHORD_META, 'catalog-index.json');

/** Separators, a drive or stream colon, NUL: anything that makes an id more than one folder. */
const NON_SEGMENT_CHARACTERS = /[\\/:\0]/;

/**
 * `~/.agentskills/<skillId>`: the folder Chord writes and deletes for that
 * skill. The id comes from the renderer or a remote catalog, so it must name
 * one folder directly inside the root: not empty, no separators, no leading
 * dot (`.`, `..` and Chord's own `.chord`). It is looser than
 * `isValidSkillName`, the rule for new names, because a folder the user put
 * there under another name is listed too and must stay uninstallable.
 */
export function resolveManagedSkillDir(skillId: string): string {
  const skillDir = path.join(SKILLS_ROOT, skillId);
  if (
    skillId.startsWith('.') ||
    NON_SEGMENT_CHARACTERS.test(skillId) ||
    path.dirname(skillDir) !== SKILLS_ROOT
  ) {
    throw new Error(`Invalid skill id ${JSON.stringify(skillId)}: a skill id is one folder name`);
  }
  return skillDir;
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
