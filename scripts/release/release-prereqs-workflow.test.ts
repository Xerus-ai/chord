import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * .github/workflows/release-prereqs.yml: proves, before a release PR exists, that every variable
 * release.yml reads is set and that the box runs main's deploy.sh. The scripts are taken from
 * the file and run. The bugs these catch: a variable release.yml gained that is not checked, a
 * variable's value in a public log, a stale deploy.sh that passes, and an unreachable box that
 * reads as a stale one.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (name: string) => readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');

interface Step {
  name?: string;
  run?: string;
  env?: Record<string, string>;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { if?: string; steps: Step[] }>;
}
const TEXT = read('release-prereqs.yml');
const workflow = parse(TEXT) as Workflow;

function step(job: string, name: string): Step & { run: string } {
  const found = workflow.jobs[job].steps.find((s) => s.name === name);
  if (!found?.run) throw new Error(`no step "${name}" with a script in job ${job}`);
  return found as Step & { run: string };
}

/** Git Bash on Windows (a bare bash.exe on PATH is usually WSL's); bash elsewhere. */
function bashPath(): string {
  if (process.platform !== 'win32') return 'bash';
  const git = execFileSync('where', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
  for (let dir = dirname(git); dir !== dirname(dir); dir = dirname(dir)) {
    const bash = join(dir, 'bin', 'bash.exe');
    if (existsSync(bash)) return bash;
  }
  throw new Error(`no Git Bash next to ${git}`);
}
const BASH = bashPath();

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'release-prereqs-'));
  temps.push(dir);
  return dir;
}

/** Runs a step's script as Actions does (bash -eo pipefail). */
function runScript(script: string, env: Record<string, string>, cwd = temp()) {
  const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...env },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

describe('release-prereqs.yml', () => {
  it('starts only by hand, on main, and reads only', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(workflow.jobs))
      expect(job.if).toBe("github.ref == 'refs/heads/main'");
  });

  it('checks every variable release.yml reads, and no other', () => {
    const wanted = [...read('release.yml').matchAll(/\$\{\{\s*vars\.(\w+)/g)].map((m) => m[1]);
    const env = step('vars', 'Every variable release.yml reads is set').env ?? {};

    expect(wanted.length).toBeGreaterThan(0);
    expect(Object.keys(env).sort()).toEqual([...new Set(wanted)].map((n) => `HAS_${n}`).sort());
    // Presence only: the job's env is printed in a public log.
    for (const [key, value] of Object.entries(env))
      expect(value).toBe(`\${{ vars.${key.slice('HAS_'.length)} != '' }}`);
  });

  it('fails naming an unset variable', () => {
    const { run } = step('vars', 'Every variable release.yml reads is set');

    const short = runScript(run, { HAS_ALPHA: 'true', HAS_BETA: 'false' });
    expect(short.code).toBe(1);
    expect(short.out).toContain('BETA');
    expect(short.out).not.toContain('ALPHA');
    expect(runScript(run, { HAS_ALPHA: 'true', HAS_BETA: 'true' }).code).toBe(0);
  });
});

describe('release-prereqs.yml deploy-sh', () => {
  const READ = "Read the box's deploy.sh hash";
  const COMPARE = "The box runs main's deploy.sh";

  /**
   * Runs the read step with an ssh that prints `answer` and exits `code`. It is a function, not a
   * program on PATH: Git Bash puts its own bin dirs ahead of any PATH, so the real ssh would run.
   */
  function readFrom(answer: string, code: number) {
    const dir = temp();
    const ssh = `ssh() { echo "$@" >"$RUNNER_TEMP/request"; echo '${answer}'; return ${code}; }\n`;
    const env = {
      RUNNER_TEMP: dir.replace(/\\/g, '/'),
      SSH_KEY: 'key',
      KNOWN_HOSTS: 'pinned',
      DEPLOY_HOST: 'box.invalid',
    };
    return { dir, env, ...runScript(ssh + step('deploy-sh', READ).run, env) };
  }

  it('asks the box only for its version, against the pinned host key', () => {
    const r = readFrom('a'.repeat(64), 0);

    expect(r.code).toBe(0);
    const request = readFileSync(join(r.dir, 'request'), 'utf8').trim();
    expect(request).toMatch(/ deploy@box\.invalid version$/);
    expect(request).toContain('StrictHostKeyChecking=yes');
    expect(readFileSync(join(r.dir, 'known_hosts'), 'utf8').trim()).toBe('pinned');
  });

  it('fails the read step, not the compare step, when the box gives no hash', () => {
    const unreachable = readFrom('a'.repeat(64), 255);
    expect(unreachable.code).not.toBe(0);
    expect(existsSync(join(unreachable.dir, 'request'))).toBe(true);
    const refused = readFrom('request refused', 0);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('did not answer version with a sha256');
  });

  it('fails when the box runs another deploy.sh', () => {
    const main = '#!/bin/sh\necho deployed\n';
    const tree = temp();
    mkdirSync(join(tree, 'server', 'deploy'), { recursive: true });
    writeFileSync(join(tree, 'server', 'deploy', 'deploy.sh'), main);
    const compare = (hash: string) => {
      const box = readFrom(hash, 0);
      return runScript(step('deploy-sh', COMPARE).run, box.env, tree);
    };

    expect(compare(createHash('sha256').update(main).digest('hex')).code).toBe(0);
    const stale = compare('0'.repeat(64));
    expect(stale.code).toBe(1);
    expect(stale.out).toContain('bootstrap.sh');
  });
});
