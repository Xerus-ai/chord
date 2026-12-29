export interface SkillFrontmatter {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  'allowed-tools'?: string;
}

export interface CatalogSkill {
  /** Skill directory name */
  id: string;
  /** Human-readable display name */
  displayName: string;
  /** Short description */
  description: string;
  /** Catalog source */
  source: 'openai' | 'anthropic' | 'local';
  /** GitHub URL */
  sourceUrl?: string;
  /** Icon URL (OpenAI skills have SVG/PNG) */
  iconUrl?: string;
  /** Hex color */
  brandColor?: string;
  /** Example prompt */
  defaultPrompt?: string;
  /** Full SKILL.md content (loaded lazily) */
  skillMdContent?: string;
  /** Parsed frontmatter */
  frontmatter: SkillFrontmatter;
  /** Whether skill is installed locally */
  installed: boolean;
  /** Filesystem path if installed */
  localPath?: string;
  /**
   * What Uninstall deletes: the skill's entry in Chord's own `~/.agentskills`.
   * Absent for a skill found only in an agent's folder, which Chord leaves alone.
   */
  managedPath?: string;
}

export interface CatalogIndex {
  version: number;
  lastUpdated: string;
  skills: CatalogSkill[];
}

export interface HarnessEntry {
  name: string;
  type: 'skill' | 'command';
}

/** A slash-invocable command or skill discovered from an agent's real config dirs. */
export interface ProviderSlashCommand {
  /** Invocation name without the leading slash (e.g. "qa", "workflows:dev") */
  name: string;
  type: 'skill' | 'command';
  description: string;
  scope: 'global' | 'project';
}

export interface DetectedAgent {
  id: string;
  name: string;
  configDir: string;
  installed: boolean;
  skills: HarnessEntry[];
  commands: HarnessEntry[];
}
