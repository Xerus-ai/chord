import * as fs from 'node:fs';
import * as path from 'node:path';
import { agentTargets, type AgentSyncTarget } from '@shared/skills/agentTargets';
import { isPathInside } from '@main/core/artifact-pages/path-containment';
import { pathEntryExists, resolveManagedSkillDir, SKILLS_ROOT } from './skill-paths';

/**
 * A skill is offered to each installed agent as a link at the agent's own
 * path for it (`~/.claude/commands/<id>`, `~/.codex/skills/<id>`, ...) to
 * `~/.agentskills/<id>`. Those agent folders also hold the user's own
 * commands and skills, so Chord touches an entry there only when it is a link
 * into `~/.agentskills`, which only Chord makes (devstation-tv8n.76).
 */

export class SkillTargetConflictError extends Error {
  constructor(
    readonly skillId: string,
    readonly targetPath: string,
    agentName: string
  ) {
    super(
      `Cannot add skill "${skillId}": ${agentName} already has ${targetPath}, which Chord did not create. ` +
        'Choose another name, or move that folder first.'
    );
    this.name = 'SkillTargetConflictError';
  }
}

type AgentEntry = 'absent' | 'chord-link' | 'foreign';

async function inspectAgentEntry(entryPath: string): Promise<AgentEntry> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(entryPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
  if (!stat.isSymbolicLink()) return 'foreign';
  const target = path.resolve(path.dirname(entryPath), await fs.promises.readlink(entryPath));
  // Strictly inside the root: the link's target folder sits in it or below.
  return isPathInside(SKILLS_ROOT, path.dirname(target)) ? 'chord-link' : 'foreign';
}

/** Agents whose config folder exists, i.e. installed on this machine. */
async function listInstalledAgents(): Promise<AgentSyncTarget[]> {
  const installed: AgentSyncTarget[] = [];
  for (const target of agentTargets) {
    if (await pathEntryExists(target.configDir)) installed.push(target);
  }
  return installed;
}

/** Throws `SkillTargetConflictError` if any agent has an entry for `skillId` Chord did not make. */
export async function assertAgentTargetsFree(skillId: string): Promise<void> {
  resolveManagedSkillDir(skillId);
  for (const target of agentTargets) {
    const entryPath = target.getSkillDir(skillId);
    if ((await inspectAgentEntry(entryPath)) === 'foreign') {
      throw new SkillTargetConflictError(skillId, entryPath, target.name);
    }
  }
}

/** Links `~/.agentskills/<skillId>` into every installed agent, replacing only Chord's own links. */
export async function linkSkillToAgents(skillId: string): Promise<void> {
  const skillDir = resolveManagedSkillDir(skillId);
  for (const target of await listInstalledAgents()) {
    const entryPath = target.getSkillDir(skillId);
    const entry = await inspectAgentEntry(entryPath);
    if (entry === 'foreign') throw new SkillTargetConflictError(skillId, entryPath, target.name);
    if (entry === 'chord-link') await fs.promises.unlink(entryPath);
    else await fs.promises.mkdir(path.dirname(entryPath), { recursive: true });
    await fs.promises.symlink(skillDir, entryPath, 'junction');
  }
}

/** Removes Chord's links for `skillId` from every agent; anything else there is the user's. */
export async function unlinkSkillFromAgents(skillId: string): Promise<void> {
  resolveManagedSkillDir(skillId);
  for (const target of agentTargets) {
    const entryPath = target.getSkillDir(skillId);
    if ((await inspectAgentEntry(entryPath)) === 'chord-link') await fs.promises.unlink(entryPath);
  }
}

/** Removes a skill Chord manages: its agent links, then `~/.agentskills/<skillId>`. */
export async function removeManagedSkill(skillId: string): Promise<void> {
  const skillDir = resolveManagedSkillDir(skillId);
  await unlinkSkillFromAgents(skillId);
  await fs.promises.rm(skillDir, { recursive: true, force: true });
}
