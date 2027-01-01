import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
      `import config from ${JSON.stringify(config)};\nexport default [...config, ${JSON.stringify(WITHOUT_TYPES)}];\n`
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
    [
      'import of main',
      'chord/process-boundary',
      "import type { Lane } from '@main/lanes';\nexport type L = Lane;",
    ],
    ['silent catch', 'chord/no-silent-catch', 'void save().catch(() => null);'],
    [
      'inline hex',
      'no-restricted-syntax',
      'export const A = () => <div className="bg-[#161718]" />;',
    ],
    [
      'raw text size',
      'no-restricted-syntax',
      `export const A = () => <div className="${RAW_SIZE}" />;`,
    ],
  ])('do not cover a new %s in the same file', (_what, rule, line) => {
    write(BOUNDARY, SILENT, line);
    const run = eslint();
    expect(run.status).toBe(1);
    expect(run.output).toContain(rule);
  });

  it('fail once fixed, until lint:prune-suppressions removes the record', () => {
    write(BOUNDARY);
    const fixed = eslint();
    expect(fixed.status).toBe(2);
    expect(fixed.output).toContain('--prune-suppressions');

    const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const [command, ...args] = scripts['lint:prune-suppressions'].split(' ');
    expect(command).toBe('eslint');
    expect(args[0]).toBe('.');
    expect(eslint(...args.slice(1)).status).toBe(0);
    expect(recorded()).toEqual({ [FILE]: { 'chord/process-boundary': { count: 1 } } });
    expect(eslint().status).toBe(0);
  }, 60_000);

  it('fail for a renamed file, until its entry is moved to the new path', () => {
    const renamed = 'src/renderer/lib/lane-list.tsx';
    renameSync(path.join(project, FILE), path.join(project, renamed));
    try {
      const run = eslint();
      expect(run.status).toBe(1);
      expect(run.output).toContain('move its entry there to the new path');

      const moved = { [renamed]: recorded()[FILE] };
      writeFileSync(path.join(project, SUPPRESSIONS), JSON.stringify(moved));
      expect(eslint()).toEqual({ status: 0, output: '' });
    } finally {
      rmSync(path.join(project, renamed));
    }
  });
});

describe("ESLint's cache", () => {
  it('drops its results when a rule changes', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'chord-lint-cache-'));
    try {
      const rules = path.join(folder, 'scripts', 'lint', 'chord-rules.ts');
      mkdirSync(path.dirname(rules), { recursive: true });
      copyFileSync(path.join(ROOT, 'scripts', 'lint', 'chord-rules.ts'), rules);
      copyFileSync(path.join(ROOT, 'tsconfig.json'), path.join(folder, 'tsconfig.json'));
      writeFileSync(
        path.join(folder, 'eslint.config.ts'),
        "import { chordRules } from './scripts/lint/chord-rules';\nexport default [{ files: ['*.js'], plugins: { chord: chordRules }, rules: { 'chord/no-silent-catch': 'error' } }];\n"
      );
      writeFileSync(path.join(folder, 'lanes.js'), 'load().catch(() => {});\n');
      const lint = () =>
        spawnSync(process.execPath, [ESLINT, 'lanes.js', '--cache'], {
          cwd: folder,
          encoding: 'utf8',
        }).stdout;

      expect(lint()).toContain('This catch hides every error');
      const source = readFileSync(rules, 'utf8');
      writeFileSync(rules, source.replace('This catch hides every error', 'Edited rule'));
      expect(lint()).toContain('Edited rule');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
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
    expect(
      files.filter((file) => !existsSync(path.join(ROOT, file))),
      'deleted file: pnpm run lint:prune-suppressions; renamed file: move its entry to the new path'
    ).toEqual([]);
  });
});
