import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ROOT, WITHOUT_TYPES } from './_testing/lint-config';

/**
 * eslint-suppressions.json records the violations that were there when a rule came, so only new
 * ones fail. ESLint's own command line runs here on a small project that uses this repository's
 * config: the records are read by the command, not by the ESLint class.
 */
const ESLINT = path.join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
const FILE = 'src/renderer/lib/lanes.tsx';
const SUPPRESSIONS = 'eslint-suppressions.json';
const BOUNDARY = "import '@main/rpc';";
const SILENT = 'void load().catch(() => {});';
// Spelled in two parts: the ban on it reads this file too.
const RAW_SIZE = ['text', 'sm'].join('-');

let project: string;
let records: string;

const write = (...lines: string[]) =>
  writeFileSync(path.join(project, FILE), `${lines.join('\n')}\n`);

function eslint(...args: string[]) {
  const run = spawnSync(process.execPath, [ESLINT, '.', ...args], {
    cwd: project,
    encoding: 'utf8',
  });
  return { status: run.status, output: run.stdout + run.stderr };
}

const recorded = () => JSON.parse(readFileSync(path.join(project, SUPPRESSIONS), 'utf8'));

describe('recorded lint violations', () => {
  // Recorded once: each start of ESLint takes seconds.
  beforeAll(() => {
    project = mkdtempSync(path.join(tmpdir(), 'chord-lint-'));
    mkdirSync(path.join(project, path.dirname(FILE)), { recursive: true });
    const config = path.join(ROOT, 'eslint.config.ts').replaceAll('\\', '/');
    writeFileSync(
      path.join(project, 'eslint.config.ts'),
      `import config from '${config}';\nexport default [...config, ${JSON.stringify(WITHOUT_TYPES)}];\n`
    );
    write(BOUNDARY, SILENT);
    const record = eslint(
      '--suppress-rule',
      'chord/process-boundary',
      '--suppress-rule',
      'chord/no-silent-catch'
    );
    expect(record).toEqual({ status: 0, output: '' });
    records = readFileSync(path.join(project, SUPPRESSIONS), 'utf8');
  });

  beforeEach(() => {
    write(BOUNDARY, SILENT);
    writeFileSync(path.join(project, SUPPRESSIONS), records);
  });

  afterAll(() => rmSync(project, { recursive: true, force: true }));

  it('pass while the file has no more than were recorded, on every system', () => {
    // Forward slashes: a record written on Windows is read on Linux.
    expect(Object.keys(recorded())).toEqual([FILE]);
    expect(eslint()).toEqual({ status: 0, output: '' });
  });

  it.each([
    ['import of main', "import type { Lane } from '@main/lanes';\nexport type L = Lane;"],
    ['silent catch', 'void save().catch(() => null);'],
    ['inline hex', 'export const A = () => <div className="bg-[#161718]" />;'],
    ['raw text size', `export const A = () => <div className="${RAW_SIZE}" />;`],
  ])('do not cover a new %s in the same file', (_what, line) => {
    write(BOUNDARY, SILENT, line);
    expect(eslint().status).toBe(1);
  });

  it('fail once fixed, until lint:prune-suppressions removes the record', () => {
    write(BOUNDARY);
    const fixed = eslint();
    expect(fixed.status).toBe(2);
    expect(fixed.output).toContain('--prune-suppressions');

    const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const [command, ...args] = scripts['lint:prune-suppressions'].split(' ');
    expect(command).toBe('eslint');
    expect(eslint(...args.slice(1)).status).toBe(0);
    expect(recorded()).toEqual({ [FILE]: { 'chord/process-boundary': { count: 1 } } });
    expect(eslint().status).toBe(0);
  });
});

describe('the repository', () => {
  it('records violations of the two rules that came after their code, of no other rule', () => {
    const files: Record<string, object> = JSON.parse(
      readFileSync(path.join(ROOT, SUPPRESSIONS), 'utf8')
    );
    const own = ['chord/no-silent-catch', 'chord/process-boundary'];
    const others = Object.entries(files).flatMap(([file, rules]) =>
      Object.keys(rules).flatMap((rule) => (own.includes(rule) ? [] : [`${file}: ${rule}`]))
    );
    expect(others).toEqual([]);
  });

  // ESLint reads the records of the files it lints, so it never reports one left by a rename or a
  // deletion, and a new file at that path would inherit it.
  it('records violations only of files that exist', () => {
    const files = Object.keys(JSON.parse(readFileSync(path.join(ROOT, SUPPRESSIONS), 'utf8')));
    expect(files.filter((file) => !existsSync(path.join(ROOT, file)))).toEqual([]);
  });
});
