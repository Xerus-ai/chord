import type { CatalogSkill } from '@shared/skills/types';
import { parseFrontmatter } from '@shared/skills/validation';
import { httpsGet } from './https-get';

/**
 * Where a library skill's SKILL.md is downloaded from; null when the skill names no
 * source, and an error when its source is not a folder on GitHub, e.g.
 * https://github.com/openai/skills/tree/main/skills/.curated/linear
 * → https://raw.githubusercontent.com/openai/skills/main/skills/.curated/linear/SKILL.md
 */
export function getSkillMdUrl(skill: CatalogSkill): string | null {
  if (skill.source === 'local' || !skill.sourceUrl) return null;
  const match = skill.sourceUrl.match(/github\.com\/([^/]+\/[^/]+)\/tree\/main\/(.+)/);
  if (!match) throw new Error(`Skill "${skill.id}" has an unsupported source: ${skill.sourceUrl}`);
  return `https://raw.githubusercontent.com/${match[1]}/main/${match[2]}/SKILL.md`;
}

export async function fetchOpenAICatalog(): Promise<CatalogSkill[]> {
  const baseUrl = 'https://api.github.com/repos/openai/skills/contents/skills';
  const rawBase = 'https://raw.githubusercontent.com/openai/skills/main/skills';

  // Fetch both curated and system skills
  const [curatedData, systemData] = await Promise.all([
    httpsGet(`${baseUrl}/.curated`),
    httpsGet(`${baseUrl}/.system`).catch(() => '[]'),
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
        const yamlContent = await httpsGet(yamlUrl);
        const parsed = parseSimpleYaml(yamlContent);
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
          const md = await httpsGet(mdUrl);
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

export async function fetchAnthropicCatalog(): Promise<CatalogSkill[]> {
  const url = 'https://api.github.com/repos/anthropics/skills/contents/skills';
  const rawBase = 'https://raw.githubusercontent.com/anthropics/skills/main/skills';
  const data = await httpsGet(url);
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
      const md = await httpsGet(mdUrl);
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
function parseSimpleYaml(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const match = line.match(/^\s+(\w+):\s*"?([^"]*)"?\s*$/);
    if (match) {
      result[match[1]] = match[2].trim();
    }
  }
  return result;
}
