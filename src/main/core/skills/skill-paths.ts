import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Chord's own skills folder: every skill Chord creates or installs lives here. */
export const SKILLS_ROOT = path.join(os.homedir(), '.agentskills');
export const CHORD_META = path.join(SKILLS_ROOT, '.chord');
export const CATALOG_INDEX_PATH = path.join(CHORD_META, 'catalog-index.json');

export class InvalidSkillIdError extends Error {
  constructor(skillId: string) {
    super(`Invalid skill id ${JSON.stringify(skillId)}: a skill id is a single folder name`);
    this.name = 'InvalidSkillIdError';
  }
}

/** Separators, a drive or stream colon, NUL: anything that makes an id more than one folder. */
const NON_SEGMENT_CHARACTERS = /[\\/:\0]/;

/**
 * `~/.agentskills/<skillId>`: the folder Chord deletes and replaces for that
 * skill. The id comes from the renderer or a remote catalog, so it must name
 * one folder directly inside the root: not empty, no separators, and no
 * leading dot (`.`, `..` and Chord's own `.chord` metadata folder).
 */
export function resolveManagedSkillDir(skillId: string): string {
  if (!skillId || skillId.startsWith('.') || NON_SEGMENT_CHARACTERS.test(skillId)) {
    throw new InvalidSkillIdError(skillId);
  }
  const skillDir = path.resolve(SKILLS_ROOT, skillId);
  if (path.dirname(skillDir) !== SKILLS_ROOT) throw new InvalidSkillIdError(skillId);
  return skillDir;
}

/** Whether anything, even a dangling link, sits at `entryPath`. */
export async function pathEntryExists(entryPath: string): Promise<boolean> {
  try {
    await fs.promises.lstat(entryPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
