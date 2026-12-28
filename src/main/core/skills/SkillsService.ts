import * as fs from 'node:fs';
import * as path from 'node:path';
import { agentTargets, skillScanPaths } from '@shared/skills/agentTargets';
import type {
  CatalogIndex,
  CatalogSkill,
  DetectedAgent,
  HarnessEntry,
  ProviderSlashCommand,
} from '@shared/skills/types';
import { generateSkillMd, isValidSkillName, parseFrontmatter } from '@shared/skills/validation';
import { log } from '@main/lib/logger';
import { assertAgentTargetsFree, linkSkillToAgents, removeManagedSkill } from './agent-skill-links';
import bundledCatalog from './bundled-catalog.json';
import { httpsGet, type FetchText } from './https-get';
import {
  CATALOG_INDEX_PATH,
  CHORD_META,
  pathEntryExists,
  resolveManagedSkillDir,
  SKILLS_ROOT,
} from './skill-paths';

export class SkillsService {
  private static readonly CATALOG_VERSION = 2;
  private catalogCache: CatalogIndex | null = null;
  private readonly fetchText: FetchText;

  constructor(options: { fetchText?: FetchText } = {}) {
    this.fetchText = options.fetchText ?? httpsGet;
  }

  async initialize(): Promise<void> {
    await fs.promises.mkdir(SKILLS_ROOT, { recursive: true });
    await fs.promises.mkdir(CHORD_META, { recursive: true });
  }

  async getCatalogIndex(): Promise<CatalogIndex> {
    if (this.catalogCache) {
      return this.mergeInstalledState(this.catalogCache);
    }

    // Try disk cache — only use if its version matches current
    try {
      const data = await fs.promises.readFile(CATALOG_INDEX_PATH, 'utf-8');
      const diskCache = JSON.parse(data) as CatalogIndex;
      if (diskCache.version >= SkillsService.CATALOG_VERSION) {
        this.catalogCache = diskCache;
        return this.mergeInstalledState(this.catalogCache);
      }
      // Stale disk cache — fall through to bundled
    } catch {
      // No disk cache — fall back to bundled catalog
    }

    const bundled = this.loadBundledCatalog();
    this.catalogCache = bundled;
    return this.mergeInstalledState(bundled);
  }

  async refreshCatalog(): Promise<CatalogIndex> {
    try {
      const [openaiSkills, anthropicSkills] = await Promise.allSettled([
        this.fetchOpenAICatalog(),
        this.fetchAnthropicCatalog(),
      ]);

      const allSkills: CatalogSkill[] = [];
      if (openaiSkills.status === 'fulfilled') {
        allSkills.push(...openaiSkills.value);
      }
      if (anthropicSkills.status === 'fulfilled') {
        allSkills.push(...anthropicSkills.value);
      }

      // Deduplicate by id — first occurrence wins
      const seen = new Set<string>();
      const skills = allSkills.filter((s) => {
        if (seen.has(s.id)) return false;
        seen.add(s.id);
        return true;
      });

      // If both failed, fall back to bundled
      if (skills.length === 0) {
        log.warn('Failed to fetch any remote catalogs, using bundled');
        return this.getCatalogIndex();
      }

      const catalog: CatalogIndex = {
        version: SkillsService.CATALOG_VERSION,
        lastUpdated: new Date().toISOString(),
        skills,
      };

      this.catalogCache = catalog;
      await fs.promises.writeFile(CATALOG_INDEX_PATH, JSON.stringify(catalog, null, 2));
      return this.mergeInstalledState(catalog);
    } catch (error) {
      log.error('Failed to refresh catalog:', error);
      return this.getCatalogIndex();
    }
  }

  async getInstalledSkills(): Promise<CatalogSkill[]> {
    await this.initialize();
    const seen = new Set<string>();
    const skills: CatalogSkill[] = [];

    // Scan all known skill directories (central + agent-specific)
    const dirsToScan = [SKILLS_ROOT, ...skillScanPaths];

    for (const dir of dirsToScan) {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue; // Directory doesn't exist
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (seen.has(entry.name)) continue; // Already found this skill

        let skillDir = path.join(dir, entry.name);

        // Resolve symlinks to get the real path and verify it's a directory
        try {
          const realPath = await fs.promises.realpath(skillDir);
          const stat = await fs.promises.stat(realPath);
          if (!stat.isDirectory()) continue;
          skillDir = realPath;
        } catch (err) {
          log.warn(`Skipping skill "${entry.name}" in ${dir}: failed to resolve path`, err);
          continue;
        }

        const skillMdPath = path.join(skillDir, 'SKILL.md');
        try {
          const content = await fs.promises.readFile(skillMdPath, 'utf-8');
          const { frontmatter } = parseFrontmatter(content);
          seen.add(entry.name);
          skills.push({
            id: entry.name,
            displayName: frontmatter.name || entry.name,
            description: frontmatter.description || '',
            source: 'local',
            frontmatter,
            installed: true,
            localPath: skillDir,
            skillMdContent: content,
          });
        } catch {
          // No SKILL.md — not a valid skill directory, skip silently
        }
      }
    }

    return skills;
  }

  async getSkillDetail(skillId: string): Promise<CatalogSkill | null> {
    const catalog = await this.getCatalogIndex();
    const skill = catalog.skills.find((s) => s.id === skillId);
    if (!skill) return null;

    // Installed: the full SKILL.md from disk. A failed read or download is
    // the modal's error to show (with Retry), not an empty detail.
    if (skill.installed && skill.localPath) {
      const content = await fs.promises.readFile(path.join(skill.localPath, 'SKILL.md'), 'utf-8');
      return { ...skill, skillMdContent: content };
    }

    // Uninstalled catalog skills: SKILL.md from GitHub
    if (!skill.installed && !skill.skillMdContent) {
      const mdUrl = this.getSkillMdUrl(skill);
      if (mdUrl) return { ...skill, skillMdContent: await this.fetchText(mdUrl) };
    }

    return skill;
  }

  private getSkillMdUrl(skill: CatalogSkill): string | null {
    if (skill.source === 'openai' && skill.sourceUrl) {
      // e.g. https://github.com/openai/skills/tree/main/skills/.curated/linear
      // → https://raw.githubusercontent.com/openai/skills/main/skills/.curated/linear/SKILL.md
      const match = skill.sourceUrl.match(/github\.com\/([^/]+\/[^/]+)\/tree\/main\/(.+)/);
      if (match) {
        return `https://raw.githubusercontent.com/${match[1]}/main/${match[2]}/SKILL.md`;
      }
    }
    if (skill.source === 'anthropic' && skill.sourceUrl) {
      const match = skill.sourceUrl.match(/github\.com\/([^/]+\/[^/]+)\/tree\/main\/(.+)/);
      if (match) {
        return `https://raw.githubusercontent.com/${match[1]}/main/${match[2]}/SKILL.md`;
      }
    }
    return null;
  }

  async installSkill(skillId: string): Promise<CatalogSkill> {
    const skillDir = resolveManagedSkillDir(skillId);
    await this.initialize();
    const catalog = await this.getCatalogIndex();
    const skill = catalog.skills.find((s) => s.id === skillId);
    if (!skill) throw new Error(`Skill "${skillId}" not found in catalog`);
    if (skill.installed) throw new Error(`Skill "${skillId}" is already installed`);
    // Never replace a folder Chord did not just make (devstation-tv8n.76/.77).
    if (await pathEntryExists(skillDir)) {
      throw new Error(`Cannot install "${skillId}": ${skillDir} already exists`);
    }
    await assertAgentTargetsFree(skillId);

    // A skill from a library is its SKILL.md: a failed download fails the
    // install. Only a skill with no SKILL.md to download gets the generated one.
    const mdUrl = this.getSkillMdUrl(skill);
    const content = mdUrl
      ? await this.fetchText(mdUrl)
      : generateSkillMd(skill.displayName, skill.description);

    // Written beside the target and renamed into place, so an interrupted
    // write never leaves a half skill at ~/.agentskills/<id>.
    const tmpDir = `${skillDir}.tmp-${Date.now()}`;
    await fs.promises.mkdir(tmpDir);
    try {
      await fs.promises.writeFile(path.join(tmpDir, 'SKILL.md'), content);
      await fs.promises.rename(tmpDir, skillDir);
    } catch (error) {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
      throw error;
    }
    await this.linkOrRollBack(skillId);

    this.catalogCache = null;
    return { ...skill, installed: true, localPath: skillDir, skillMdContent: content };
  }

  async uninstallSkill(skillId: string): Promise<void> {
    const skillDir = resolveManagedSkillDir(skillId);
    // Skills found in an agent's own folder are listed too, but are not Chord's to delete.
    if (!(await pathEntryExists(skillDir))) {
      throw new Error(
        `Skill "${skillId}" is not installed by Chord (no ${skillDir}); remove it where it lives.`
      );
    }
    await removeManagedSkill(skillId);
    this.catalogCache = null;
  }

  async createSkill(name: string, description: string, content?: string): Promise<CatalogSkill> {
    if (!isValidSkillName(name)) {
      throw new Error(
        'Invalid skill name. Use lowercase letters, numbers, and hyphens (1-64 chars).'
      );
    }

    await this.initialize();
    const skillDir = resolveManagedSkillDir(name);
    if (await pathEntryExists(skillDir)) throw new Error(`Skill "${name}" already exists`);
    await assertAgentTargetsFree(name);

    const skillContent = generateSkillMd(name, description, content?.trim());
    await fs.promises.mkdir(skillDir);
    try {
      await fs.promises.writeFile(path.join(skillDir, 'SKILL.md'), skillContent);
    } catch (error) {
      await fs.promises.rm(skillDir, { recursive: true, force: true });
      throw error;
    }
    await this.linkOrRollBack(name);

    // Invalidate cache
    this.catalogCache = null;

    const { frontmatter } = parseFrontmatter(skillContent);
    return {
      id: name,
      displayName: name,
      description,
      source: 'local',
      frontmatter,
      installed: true,
      localPath: skillDir,
      skillMdContent: skillContent,
    };
  }

  /**
   * Links a skill Chord just wrote into the agents. On failure (an agent
   * entry appeared since the conflict check, a link Chord may not create)
   * the skill and its links are removed again, then the failure is thrown.
   */
  private async linkOrRollBack(skillId: string): Promise<void> {
    try {
      await linkSkillToAgents(skillId);
    } catch (error) {
      await removeManagedSkill(skillId).catch((cleanupError: unknown) => {
        log.error(`Could not remove the partly installed skill "${skillId}":`, cleanupError);
      });
      throw error;
    }
  }

  /**
   * Slash commands the selected agent can actually run: scans the provider's
   * real config dirs — global (~/.claude/commands, ~/.claude/skills, …) and
   * project-level (<repo>/.claude/…) — instead of any hardcoded list. A
   * project entry shadows a global entry of the same name, matching how the
   * agents themselves resolve commands.
   */
  async listProviderCommands(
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
            const description = await this.readCommandDescription(path.join(dir, entry.name));
            byName.set(name, { name, type, description: description ?? '', scope: root.scope });
            continue;
          }

          if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

          if (type === 'skill') {
            const description = await this.readCommandDescription(
              path.join(dir, entry.name, 'SKILL.md')
            );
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
            const description = await this.readCommandDescription(
              path.join(dir, entry.name, file.name)
            );
            byName.set(name, { name, type, description: description ?? '', scope: root.scope });
          }
        }
      }
    }

    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Frontmatter description of a command/skill md file; null when unreadable. */
  private async readCommandDescription(mdPath: string): Promise<string | null> {
    try {
      const content = await fs.promises.readFile(mdPath, 'utf-8');
      return parseFrontmatter(content).frontmatter.description || '';
    } catch {
      return null;
    }
  }

  async getDetectedAgents(): Promise<DetectedAgent[]> {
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

  // --- Private helpers ---

  private loadBundledCatalog(): CatalogIndex {
    return bundledCatalog as CatalogIndex;
  }

  private async mergeInstalledState(catalog: CatalogIndex): Promise<CatalogIndex> {
    const installed = await this.getInstalledSkills();
    const installedMap = new Map(installed.map((s) => [s.id, s]));

    // Deduplicate catalog skills by id (first occurrence wins)
    const seen = new Set<string>();
    const dedupedSkills = catalog.skills.filter((s) => {
      if (seen.has(s.id)) return false;
      seen.add(s.id);
      return true;
    });

    const mergedSkills = dedupedSkills.map((skill) => {
      const local = installedMap.get(skill.id);
      if (local) {
        installedMap.delete(skill.id);
        return {
          ...skill,
          installed: true,
          localPath: local.localPath,
          skillMdContent: local.skillMdContent,
        };
      }
      return { ...skill, installed: false };
    });

    // Add locally-installed skills not in the catalog
    for (const local of installedMap.values()) {
      mergedSkills.push(local);
    }

    return { ...catalog, skills: mergedSkills };
  }

  private async fetchOpenAICatalog(): Promise<CatalogSkill[]> {
    const baseUrl = 'https://api.github.com/repos/openai/skills/contents/skills';
    const rawBase = 'https://raw.githubusercontent.com/openai/skills/main/skills';

    // Fetch both curated and system skills
    const [curatedData, systemData] = await Promise.all([
      this.fetchText(`${baseUrl}/.curated`),
      this.fetchText(`${baseUrl}/.system`).catch(() => '[]'),
    ]);

    const curatedEntries = JSON.parse(curatedData) as Array<{
      name: string;
      type: string;
      html_url?: string;
    }>;
    const systemEntries = JSON.parse(systemData) as Array<{
      name: string;
      type: string;
      html_url?: string;
    }>;

    const allEntries = [
      ...curatedEntries.map((e) => ({ ...e, category: '.curated' as const })),
      ...systemEntries.map((e) => ({ ...e, category: '.system' as const })),
    ].filter((e) => e.type === 'dir');

    // Fetch openai.yaml for each skill in parallel (with fallback)
    const skills = await Promise.all(
      allEntries.map(async (entry) => {
        const fallbackName = entry.name
          .split('-')
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');

        let displayName = fallbackName;
        let description = '';
        let iconUrl: string | undefined;
        let brandColor: string | undefined;
        let defaultPrompt: string | undefined;

        try {
          const yamlUrl = `${rawBase}/${entry.category}/${entry.name}/agents/openai.yaml`;
          const yamlContent = await this.fetchText(yamlUrl);
          const parsed = this.parseSimpleYaml(yamlContent);
          displayName = parsed['display_name'] || fallbackName;
          description = parsed['short_description'] || '';
          defaultPrompt = parsed['default_prompt'];
          brandColor = parsed['brand_color'];

          // Resolve icon URL from relative path
          const iconPath = parsed['icon_small'] || parsed['icon_large'];
          if (iconPath) {
            const cleanPath = iconPath.replace(/^\.\//, '');
            iconUrl = `${rawBase}/${entry.category}/${entry.name}/${cleanPath}`;
          }
        } catch {
          // No openai.yaml — use fallback
        }

        // If still no description, try fetching SKILL.md frontmatter
        if (!description) {
          try {
            const mdUrl = `${rawBase}/${entry.category}/${entry.name}/SKILL.md`;
            const md = await this.fetchText(mdUrl);
            const { frontmatter: fm } = parseFrontmatter(md);
            if (fm.description) description = fm.description;
          } catch {
            // Use empty string
          }
        }

        if (!description) {
          description = `${entry.name.replace(/-/g, ' ')}`;
        }

        const skill: CatalogSkill = {
          id: entry.name,
          displayName,
          description,
          source: 'openai',
          sourceUrl: entry.html_url,
          iconUrl,
          brandColor: brandColor || '#10a37f',
          defaultPrompt,
          frontmatter: { name: entry.name, description },
          installed: false,
        };
        return skill;
      })
    );

    return skills;
  }

  private async fetchAnthropicCatalog(): Promise<CatalogSkill[]> {
    const url = 'https://api.github.com/repos/anthropics/skills/contents/skills';
    const rawBase = 'https://raw.githubusercontent.com/anthropics/skills/main/skills';
    const data = await this.fetchText(url);
    const entries = JSON.parse(data) as Array<{ name: string; type: string; html_url?: string }>;
    const skills: CatalogSkill[] = [];

    for (const entry of entries) {
      if (entry.type !== 'dir') continue;
      const fallbackName = entry.name
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');

      let description = '';

      // Try to get description from SKILL.md frontmatter
      try {
        const mdUrl = `${rawBase}/${entry.name}/SKILL.md`;
        const md = await this.fetchText(mdUrl);
        const { frontmatter: fm } = parseFrontmatter(md);
        if (fm.description) description = fm.description;
      } catch {
        // Use fallback
      }

      if (!description) {
        description = `${entry.name.replace(/-/g, ' ')}`;
      }

      skills.push({
        id: entry.name,
        displayName: fallbackName,
        description,
        source: 'anthropic',
        sourceUrl: entry.html_url,
        brandColor: '#d4a574',
        frontmatter: { name: entry.name, description },
        installed: false,
      });
    }

    return skills;
  }

  /** Minimal YAML parser for openai.yaml interface block */
  private parseSimpleYaml(content: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const line of content.split('\n')) {
      const match = line.match(/^\s+(\w+):\s*"?([^"]*)"?\s*$/);
      if (match) {
        result[match[1]] = match[2].trim();
      }
    }
    return result;
  }
}

export const skillsService = new SkillsService();
