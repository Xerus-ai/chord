import * as fs from 'node:fs';
import * as path from 'node:path';
import { agentTargets, retiredSkillDirs, type AgentSyncTarget } from '@shared/skills/agentTargets';
import { log } from '@main/lib/logger';
import { pathEntryExists, resolveManagedSkillDir, SKILLS_ROOT } from './skill-paths';

/**
 * The skills Chord keeps: a folder `~/.agentskills/<id>`, offered to each
 * installed agent as a link at the agent's own path for it
 * (`~/.claude/commands/<id>`, `~/.codex/skills/<id>`, ...). Those agent
 * folders also hold the user's own commands and skills, so Chord replaces or
 * removes an entry there only when it is a link to that same skill's folder
 * (devstation-tv8n.76).
 */

export class SkillTargetConflictError extends Error {
  constructor(skillId: string, targetPath: string, agentName: string) {
    super(
      `Cannot add skill "${skillId}": ${agentName} already has ${targetPath}, which Chord did not create. ` +
        'Rename or move it first.'
    );
    this.name = 'SkillTargetConflictError';
  }
}

/** Whether the user linked an agent's skills folder to `~/.agentskills`, so it sees every skill. */
async function isSkillsRoot(dir: string): Promise<boolean> {
  try {
    return (await fs.promises.realpath(dir)) === (await fs.promises.realpath(SKILLS_ROOT));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** Installed agents (their config folder exists) that need a link to see a skill. */
async function listAgentsToLink(): Promise<AgentSyncTarget[]> {
  const installed: AgentSyncTarget[] = [];
  for (const target of agentTargets) {
    const stat = await fs.promises.stat(target.configDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat?.isDirectory()) continue;
    if (await isSkillsRoot(path.dirname(target.getSkillDir('_placeholder')))) continue;
    installed.push(target);
  }
  return installed;
}

async function inspectAgentEntry(
  entryPath: string,
  skillDir: string
): Promise<'absent' | 'chord-link' | 'foreign'> {
  if (!(await pathEntryExists(entryPath))) return 'absent';
  const stat = await fs.promises.lstat(entryPath);
  if (!stat.isSymbolicLink()) return 'foreign';
  const target = path.resolve(path.dirname(entryPath), await fs.promises.readlink(entryPath));
  return path.relative(skillDir, target) === '' ? 'chord-link' : 'foreign';
}

/** Throws unless `~/.agentskills/<skillId>` and every agent's path for it are free to write. */
export async function assertSkillCanBeAdded(skillId: string): Promise<void> {
  const skillDir = resolveManagedSkillDir(skillId);
  if (await pathEntryExists(skillDir)) {
    throw new Error(`Skill "${skillId}" already exists (${skillDir})`);
  }
  for (const target of await listAgentsToLink()) {
    const entryPath = target.getSkillDir(skillId);
    if ((await inspectAgentEntry(entryPath, skillDir)) === 'foreign') {
      throw new SkillTargetConflictError(skillId, entryPath, target.name);
    }
  }
}

async function linkSkillToAgents(skillId: string): Promise<void> {
  const skillDir = resolveManagedSkillDir(skillId);
  for (const target of await listAgentsToLink()) {
    const entryPath = target.getSkillDir(skillId);
    const entry = await inspectAgentEntry(entryPath, skillDir);
    if (entry === 'foreign') throw new SkillTargetConflictError(skillId, entryPath, target.name);
    if (entry === 'chord-link') await fs.promises.unlink(entryPath);
    else await fs.promises.mkdir(path.dirname(entryPath), { recursive: true });
    await fs.promises.symlink(skillDir, entryPath, 'junction');
  }
}

/**
 * Writes `~/.agentskills/<skillId>/SKILL.md` and links it into the agents, or
 * leaves nothing behind and throws. Returns the skill's folder.
 */
export async function addManagedSkill(skillId: string, skillMd: string): Promise<string> {
  await assertSkillCanBeAdded(skillId);
  const skillDir = resolveManagedSkillDir(skillId);

  // Written beside the target and renamed into place, so an interrupted write
  // never leaves half a skill at ~/.agentskills/<id>.
  const tmpDir = `${skillDir}.tmp-${Date.now()}`;
  await fs.promises.mkdir(tmpDir);
  try {
    await fs.promises.writeFile(path.join(tmpDir, 'SKILL.md'), skillMd);
    await fs.promises.rename(tmpDir, skillDir);
  } catch (error) {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
    throw error;
  }

  try {
    await linkSkillToAgents(skillId);
  } catch (error) {
    await removeManagedSkill(skillId).catch((cleanupError: unknown) => {
      log.error(`Could not remove the partly added skill "${skillId}":`, cleanupError);
    });
    throw error;
  }
  return skillDir;
}

/** Removes Chord's links to a skill from every agent, then `~/.agentskills/<skillId>`. */
export async function removeManagedSkill(skillId: string): Promise<void> {
  const skillDir = resolveManagedSkillDir(skillId);
  const linked = (await listAgentsToLink()).map((target) => target.getSkillDir(skillId));
  const linkedOnce = retiredSkillDirs.map((dir) => path.join(dir, skillId));
  for (const entryPath of [...linked, ...linkedOnce]) {
    if ((await inspectAgentEntry(entryPath, skillDir)) === 'chord-link')
      await fs.promises.unlink(entryPath);
  }
  await fs.promises.rm(skillDir, { recursive: true, force: true });
}
