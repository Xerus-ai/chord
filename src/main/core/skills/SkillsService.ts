import * as fs from 'node:fs';
import * as path from 'node:path';
import { skillScanPaths } from '@shared/skills/agentTargets';
import type { CatalogIndex, CatalogSkill } from '@shared/skills/types';
import { generateSkillMd, isValidSkillName, parseFrontmatter } from '@shared/skills/validation';
import { log } from '@main/lib/logger';
import bundledCatalog from './bundled-catalog.json';
import { httpsGet } from './https-get';
import { addManagedSkill, assertSkillCanBeAdded, removeManagedSkill } from './managed-skills';
import { fetchAnthropicCatalog, fetchOpenAICatalog, getSkillMdUrl } from './remote-catalogs';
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
        fetchOpenAICatalog(),
        fetchAnthropicCatalog(),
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
            managedPath: dir === SKILLS_ROOT ? path.join(dir, entry.name) : undefined,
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

    // A failed read or download is the detail modal's error to show, with Retry.
    if (skill.installed && skill.localPath) {
      const content = await fs.promises.readFile(path.join(skill.localPath, 'SKILL.md'), 'utf-8');
      return { ...skill, skillMdContent: content };
    }
    if (!skill.installed && !skill.skillMdContent) {
      const mdUrl = getSkillMdUrl(skill);
      if (mdUrl) return { ...skill, skillMdContent: await httpsGet(mdUrl) };
    }

    return skill;
  }

  async installSkill(skillId: string): Promise<CatalogSkill> {
    await this.initialize();
    const catalog = await this.getCatalogIndex();
    const skill = catalog.skills.find((s) => s.id === skillId);
    if (!skill) throw new Error(`Skill "${skillId}" not found in catalog`);
    if (skill.installed) throw new Error(`Skill "${skillId}" is already installed`);

    await assertSkillCanBeAdded(skillId);

    // A library skill is its SKILL.md: a failed download fails the install. Only
    // a skill with no SKILL.md to download gets a generated one.
    const mdUrl = getSkillMdUrl(skill);
    const content = mdUrl
      ? await httpsGet(mdUrl)
      : generateSkillMd(skill.displayName, skill.description);

    const localPath = await addManagedSkill(skillId, content);
    this.catalogCache = null;
    return {
      ...skill,
      installed: true,
      localPath,
      managedPath: localPath,
      skillMdContent: content,
    };
  }

  async uninstallSkill(skillId: string): Promise<void> {
    const skillDir = resolveManagedSkillDir(skillId);
    // Skills found in an agent's own folder are listed too, but are not Chord's to
    // delete; neither is a folder here that holds no skill.
    if (!(await pathEntryExists(path.join(skillDir, 'SKILL.md')))) {
      throw new Error(`Skill "${skillId}" is not installed by Chord (no SKILL.md in ${skillDir}).`);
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
    const skillContent = generateSkillMd(name, description, content?.trim());
    const localPath = await addManagedSkill(name, skillContent);
    this.catalogCache = null;

    const { frontmatter } = parseFrontmatter(skillContent);
    return {
      id: name,
      displayName: name,
      description,
      source: 'local',
      frontmatter,
      installed: true,
      localPath,
      managedPath: localPath,
      skillMdContent: skillContent,
    };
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
          managedPath: local.managedPath,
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
}

export const skillsService = new SkillsService();
