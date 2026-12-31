import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TestProject } from 'vitest/node';
import setupIsolatedHome from '../../scripts/vitest/isolated-home.setup';

/**
 * A test that reached `os.homedir()` wrote a server into the developer's own
 * `~/.claude.json` (devstation-tv8n.242). Here the app's vitest config runs one
 * probe suite per project in a child vitest whose HOME is a stand-in for the
 * developer's, so a project that lets its tests reach that home is seen, and the
 * real one is never at risk.
 */
const APP_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VITEST = path.join(APP_ROOT, 'node_modules', 'vitest', 'vitest.mjs');

/** Where each project's own `include` looks for a suite. */
const PROBES = {
  node: 'src/main/probe.test.ts',
  'node-lane-runs': 'src/main/core/lane-runs/probe.test.ts',
  'node-solo': 'src/main/core/solo/probe.test.ts',
  'node-codex': 'src/main/core/codex-app-server/codex-session.test.ts',
};
const ISOLATED = ['node', 'node-lane-runs', 'node-solo'] as const;

/** Variables that name a user folder or file themselves, whatever HOME says. */
const FOLDER_VARIABLES = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'APPDATA',
  'LOCALAPPDATA',
];
const FILE_VARIABLES = ['GIT_CONFIG_GLOBAL', 'CHORD_DB_FILE'];

/** Writes as the app would, commits, and reports what the suite saw. */
const probeSource = (project: string, report: string) => `
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';

it('writes to the home it is given', () => {
  const written = [path.join(os.homedir(), 'written-by-${project}')];
  for (const name of ${JSON.stringify(FOLDER_VARIABLES)}) {
    if (process.env[name]) written.push(path.join(process.env[name], 'written-by-${project}'));
  }
  for (const name of ${JSON.stringify(FILE_VARIABLES)}) {
    if (process.env[name]) written.push(process.env[name] + '.written-by-${project}');
  }
  for (const file of written) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-repo-'));
  let commit = 'ok';
  let author = '';
  try {
    execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
    execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'probe'], { stdio: 'pipe' });
    author = execFileSync('git', ['-C', repo, 'log', '-1', '--format=%ae'], { encoding: 'utf8' }).trim();
  } catch (error) {
    commit = String(error);
  }
  fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({ home: os.homedir(), userProfile: process.env.USERPROFILE, written, commit, author }));
});
`;

type Report = {
  home: string;
  userProfile: string;
  written: string[];
  commit: string;
  author: string;
};

const scratch = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), 'test-home-isolation-'))
);
const developerHome = path.join(scratch, 'developer-home');
const root = path.join(scratch, 'root');
const temp = path.join(scratch, 'temp');
const reportFile = (project: string) => path.join(scratch, `${project}.json`);
const readReport = (project: string): Report =>
  JSON.parse(fs.readFileSync(reportFile(project), 'utf8')) as Report;

/**
 * This worker's environment without its vitest variables, which would make the
 * child a worker, on the stand-in home, with every variable that names a user
 * folder set, as a developer may have it, and no git identity of its own.
 */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(VITEST|GIT_AUTHOR_|GIT_COMMITTER_)/i.test(key)) continue;
    if (key !== 'NODE_OPTIONS' && key !== 'EMAIL') env[key] = value;
  }
  for (const name of [...FOLDER_VARIABLES, ...FILE_VARIABLES]) {
    env[name] = path.join(developerHome, `from-${name}`);
  }
  return {
    ...env,
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    HOME: developerHome,
    USERPROFILE: developerHome,
    TMP: temp,
    TEMP: temp,
    TMPDIR: temp,
  };
}

beforeAll(() => {
  fs.mkdirSync(developerHome, { recursive: true });
  fs.mkdirSync(temp);
  for (const [project, file] of Object.entries(PROBES)) {
    const probe = path.join(root, file);
    fs.mkdirSync(path.dirname(probe), { recursive: true });
    fs.writeFileSync(probe, probeSource(project, reportFile(project)));
  }
  // The probes import vitest from here.
  fs.symlinkSync(path.join(APP_ROOT, 'node_modules'), path.join(root, 'node_modules'), 'junction');

  const child = spawnSync(
    process.execPath,
    [
      VITEST,
      'run',
      ...['--root', root, '--config', path.join(APP_ROOT, 'vitest.config.ts')],
      '--reporter=default',
      ...Object.keys(PROBES).flatMap((project) => ['--project', project]),
    ],
    { cwd: root, env: childEnv(), encoding: 'utf8', timeout: 120_000 }
  );
  const output = `${child.stdout}${child.stderr}`;
  expect(child.status, output).toBe(0);
  expect(child.stdout, output).toMatch(/Test Files {2}4 passed \(4\)/);
}, 150_000);

afterAll(() => {
  // The link first: a recursive remove must never follow it into the app's packages.
  fs.unlinkSync(path.join(root, 'node_modules'));
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('the home of the main-process suites', () => {
  it.each(ISOLATED)('a %s test writes nothing under the developer’s home', (project) => {
    const { home, userProfile, written } = readReport(project);
    expect(home).not.toBe(developerHome);
    expect(userProfile).toBe(home);
    expect(written).toHaveLength(1 + FOLDER_VARIABLES.length + FILE_VARIABLES.length);
    expect(written.filter((file) => !file.startsWith(home + path.sep))).toEqual([]);
    const left = fs.readdirSync(developerHome, { recursive: true }).map(String);
    expect(left.filter((name) => name.endsWith(`written-by-${project}`))).toEqual([]);
  });

  it.each(ISOLATED)('a %s test commits without the developer’s git config', (project) => {
    expect(readReport(project).commit).toBe('ok');
    // The home's own identity, not one git found on this machine.
    expect(readReport(project).author).toBe('test@chord.invalid');
  });

  it.each(ISOLATED)('the home of the %s tests is removed after the run', (project) => {
    const { home } = readReport(project);
    expect(home.startsWith(temp + path.sep), home).toBe(true);
    expect(fs.existsSync(home)).toBe(false);
  });

  it('a node-codex test keeps the developer’s home, where the codex login is', () => {
    expect(readReport('node-codex').home).toBe(developerHome);
    expect(fs.existsSync(path.join(developerHome, 'written-by-node-codex'))).toBe(true);
  });
});

describe('a user folder variable', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Set, it would keep a suite that changes only HOME on the old folder.
  it('that the developer has not set stays unset', () => {
    vi.stubEnv('CODEX_HOME', undefined);
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(developerHome, '.claude'));
    const env: Record<string, string> = {};

    setupIsolatedHome({ config: { env } } as unknown as TestProject)();

    expect(env.CLAUDE_CONFIG_DIR).toBe(path.join(env.HOME ?? '', '.claude'));
    expect(env).not.toHaveProperty('CODEX_HOME');
  });
});
