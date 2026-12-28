import * as fs from 'node:fs';
import * as path from 'node:path';
import { agentTargets } from '@shared/skills/agentTargets';
import type { DetectedAgent, HarnessEntry, ProviderSlashCommand } from '@shared/skills/types';
import { parseFrontmatter } from '@shared/skills/validation';

/**
 * Slash commands the selected agent can actually run: scans the provider's
 * real config dirs — global (~/.claude/commands, ~/.claude/skills, …) and
 * project-level (<repo>/.claude/…) — instead of any hardcoded list. A
 * project entry shadows a global entry of the same name, matching how the
 * agents themselves resolve commands.
 */
export async function listProviderCommands(
  providerId: string,
  repoPath?: string
): Promise<ProviderSlashCommand[]> {
  const target = agentTargets.find((t) => t.id === providerId);
  if (!target) return [];

  const roots: Array<{ dir: string; scope: 'global' | 'project' }> = [
    { dir: target.configDir, scope: 'global' },
  ];
  if (repoPath) {
    roots.push({ dir: path.join(repoPath, target.projectDirName), scope: 'project' });
  }

  const byName = new Map<string, ProviderSlashCommand>();
  for (const root of roots) {
    for (const { sub, type } of [
      { sub: 'commands', type: 'command' as const },
      { sub: 'skills', type: 'skill' as const },
    ]) {
      const dir = path.join(root.dir, sub);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue; // dir doesn't exist for this provider/repo
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;

        if (entry.isFile() && entry.name.endsWith('.md')) {
          const name = entry.name.replace(/\.md$/, '');
          const description = await readCommandDescription(path.join(dir, entry.name));
          byName.set(name, { name, type, description: description ?? '', scope: root.scope });
          continue;
        }

        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

        if (type === 'skill') {
          const description = await readCommandDescription(path.join(dir, entry.name, 'SKILL.md'));
          if (description === null) continue; // no SKILL.md — not a skill
          byName.set(entry.name, { name: entry.name, type, description, scope: root.scope });
          continue;
        }

        // A directory under commands/ namespaces its files: foo/bar.md → /foo:bar
        let nested: fs.Dirent[];
        try {
          nested = await fs.promises.readdir(path.join(dir, entry.name), {
            withFileTypes: true,
          });
        } catch {
          continue;
        }
        for (const file of nested) {
          if (!file.isFile() || !file.name.endsWith('.md')) continue;
          const name = `${entry.name}:${file.name.replace(/\.md$/, '')}`;
          const description = await readCommandDescription(path.join(dir, entry.name, file.name));
          byName.set(name, { name, type, description: description ?? '', scope: root.scope });
        }
      }
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Frontmatter description of a command/skill md file; null when unreadable. */
async function readCommandDescription(mdPath: string): Promise<string | null> {
  try {
    const content = await fs.promises.readFile(mdPath, 'utf-8');
    return parseFrontmatter(content).frontmatter.description || '';
  } catch {
    return null;
  }
}

export async function getDetectedAgents(): Promise<DetectedAgent[]> {
  const agents: DetectedAgent[] = [];
  for (const target of agentTargets) {
    let installed = false;
    try {
      await fs.promises.access(target.configDir);
      installed = true;
    } catch {
      // Not installed
    }

    const skills: HarnessEntry[] = [];
    const commands: HarnessEntry[] = [];

    if (installed) {
      const scanDirs: Array<{ dir: string; type: 'skill' | 'command' }> = [
        { dir: path.join(target.configDir, 'skills'), type: 'skill' },
        { dir: path.join(target.configDir, 'commands'), type: 'command' },
      ];

      for (const { dir, type } of scanDirs) {
        try {
          const entries = await fs.promises.readdir(dir, { withFileTypes: true });
          for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            if (entry.isDirectory() || entry.name.endsWith('.md')) {
              const name = entry.isDirectory() ? entry.name : entry.name.replace(/\.md$/, '');
              (type === 'skill' ? skills : commands).push({ name, type });
            }
          }
        } catch {
          // Directory doesn't exist — expected
        }
      }
    }

    agents.push({
      id: target.id,
      name: target.name,
      configDir: target.configDir,
      installed,
      skills,
      commands,
    });
  }
  return agents;
}
