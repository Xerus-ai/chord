import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { removeDirSync } from '../../src/main/lib/remove-dir-sync';

/**
 * Gives a project's tests a home folder of their own for the run (vitest
 * globalSetup, devstation-tv8n.242). The app reads and writes agent configs,
 * skills and trust files under `os.homedir()`, so on the developer's home a test
 * edits the developer's files. Vitest reads `project.config.env` when it starts
 * the workers, after this has run, so a module that resolves the home as it
 * loads sees this one too.
 */

/**
 * Variables that lead to a user's files past HOME, with the place each has by
 * default. One the developer has set is pointed there; one that is not set stays
 * so, and a suite that changes only HOME still moves everything.
 */
const DEFAULT_PLACES: Record<string, string[]> = {
  CLAUDE_CONFIG_DIR: ['.claude'],
  CODEX_HOME: ['.codex'],
  XDG_CONFIG_HOME: ['.config'],
  XDG_DATA_HOME: ['.local', 'share'],
  XDG_STATE_HOME: ['.local', 'state'],
  XDG_CACHE_HOME: ['.cache'],
  APPDATA: ['AppData', 'Roaming'],
  LOCALAPPDATA: ['AppData', 'Local'],
  GIT_CONFIG_GLOBAL: ['.gitconfig'],
  CHORD_DB_FILE: ['chord.db'],
};

/** The app commits as the user (`initGitRepository`), and git refuses without an identity. */
const GIT_CONFIG = '[user]\n\tname = chord-test\n\temail = test@chord.invalid\n';

export default function setup(project: TestProject): () => void {
  // No `chord-` prefix: `test-temp-hygiene.test.ts` looks for folders suites leave under it.
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'test-home-')));
  fs.writeFileSync(path.join(home, '.gitconfig'), GIT_CONFIG);

  Object.assign(project.config.env, { HOME: home, USERPROFILE: home });
  for (const [name, place] of Object.entries(DEFAULT_PLACES)) {
    if (process.env[name]) project.config.env[name] = path.join(home, ...place);
  }

  return () => removeDirSync(home);
}
