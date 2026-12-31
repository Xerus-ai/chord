import type { RunScriptsValue } from './run-scripts';

/** What a repository supplies that runs code here (main's `executable-bundle.ts` collects and hashes it). */

export interface ChordScripts {
  setup?: string;
  /**
   * As the team file writes it — a string, or named scripts — so an approval
   * given for a string `run` keeps its hash.
   */
  run?: RunScriptsValue;
  test?: string;
  teardown?: string;
  shellSetup?: string;
}

export interface ClaudeExecutableConfig {
  settings?: Record<string, unknown>;
  /** `.claude/settings.local.json`, only when it is committed (then it is the repository's). */
  localSettings?: Record<string, unknown>;
  mcpServers?: Record<string, unknown>;
  /** Skill, subagent and command files that run code: that code, by file path (`claude-definition-files.ts`). */
  definitions?: Record<string, string>;
}

export interface BundleContent {
  chord: ChordScripts;
  claude: ClaudeExecutableConfig;
}
