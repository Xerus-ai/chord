import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nameEscapedErrors } from './mutation/escaped-errors.mjs';

/**
 * A defect that throws where no test can catch it, such as in an event listener: vitest fails the
 * run for it, outside any test. Stryker crashed printing that error, and the check failed whatever
 * the score was (devstation-zb8y.3). Real Stryker, through the app's own config.
 */
const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const APP = join(SCRIPTS, '..');
const FILES = {
  'package.json': '{ "name": "toy", "private": true, "type": "module" }\n',
  'vitest.config.ts':
    "import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: { include: ['src/**/*.test.ts'] } });\n",
  '.gitignore': 'node_modules\nreports/\n.stryker-tmp/\n',
  'src/on-stop.ts': 'export {};\n',
  'src/on-stop.test.ts': `import { setTimeout as wait } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { onStop } from './on-stop';

it('tells whoever asked to be told', async () => {
  const stop = new AbortController();
  let told = 0;
  onStop(stop.signal);
  onStop(stop.signal, () => (told += 1));
  stop.abort();
  await wait(50);
  expect(told).toBe(1);
});
`,
};
const ON_STOP = `export function onStop(signal: AbortSignal, tell?: () => void): void {
  signal.addEventListener('abort', () => {
    if (!tell) return;
    tell();
  });
}
`;

describe('a mutant whose error escapes its test (zb8y.3)', () => {
  let dir: string;
  const put = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
  };
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  };
  const mutation = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [join(SCRIPTS, 'mutation', 'run.mjs'), '--changed', 'HEAD', ...args],
      { cwd: dir, encoding: 'utf8' }
    );

  beforeAll(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mutation-escaped-')));
    put(FILES);
    for (const name of ['stryker.config.mjs', 'vitest.mutation.config.ts'])
      copyFileSync(join(APP, name), join(dir, name));
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'base');
    symlinkSync(join(APP, 'node_modules'), join(dir, 'node_modules'), 'junction');
    put({ 'src/on-stop.ts': ON_STOP });
  });
  afterAll(() => {
    // The link first: removing the folder must not reach into the app's packages.
    unlinkSync(join(dir, 'node_modules'));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  });

  it('counts as killed and is named, in a whole run and in a shard', () => {
    const whole = mutation('--break', '50');
    expect(whole.status, whole.stdout + whole.stderr).toBe(0);
    expect(whole.stdout).toMatch(/^killed \(its error escaped a test\) src\/on-stop\.ts:3 /m);

    const shard = mutation('--shard', '1');
    expect(shard.status, shard.stdout + shard.stderr).toBe(0);
    const joined = mutation('--break', '50', '--join', 'reports/mutation');
    const verdict = (out: string) =>
      out.split(/\r?\n/).filter((line) => /^(killed|survived|mutation: score)/.test(line));
    expect(verdict(joined.stdout)).toEqual(verdict(whole.stdout));
  }, 420_000);

  // Nobody can say what the tests would have found: counted as caught, a machine short of memory
  // would pass any change.
  it('is not a test process that died: that still fails the check', () => {
    put({
      'src/on-stop.ts':
        "export function onStop(kill: boolean): number {\n  if (kill) process.kill(process.pid, 'SIGKILL');\n  return 1;\n}\n",
      'src/on-stop.test.ts':
        "import { expect, it } from 'vitest';\nimport { onStop } from './on-stop';\n\nit('goes on', () => {\n  expect(onStop(false)).toBe(1);\n});\n",
    });
    const r = mutation('--break', '50');
    expect(r.status, r.stdout + r.stderr).toBe(2);
    expect(r.stderr).toMatch(/^error src\/on-stop\.ts:2 /m);
  }, 420_000);
});

describe('nameEscapedErrors (zb8y.3)', () => {
  // As vitest hands them over: node's worker, the browser's page, and the pool for a dead worker.
  it.each([
    ['Uncaught Exception', '/app/a.test.ts', 'escaped a test in /app/a.test.ts: boom'],
    ['Unhandled Rejection', '/app/a.test.ts', 'escaped a test in /app/a.test.ts: boom'],
    ['Error', '/app/a.test.tsx', 'escaped a test in /app/a.test.tsx: boom'],
    ['Unhandled Error', undefined, 'boom'],
  ])('a %s of test file %s reads "%s"', (type, file, message) => {
    const caught: { message: string }[] = [];
    const state = { catchError: (error: { message: string }) => void caught.push(error) };
    nameEscapedErrors(state);
    state.catchError(
      Object.assign(Object.create(null), { message: 'boom', VITEST_TEST_PATH: file }),
      // @ts-expect-error -- the type is vitest's second argument, which this stand-in ignores.
      type
    );
    expect(caught.map((error) => error.message)).toEqual([message]);
  });
});
