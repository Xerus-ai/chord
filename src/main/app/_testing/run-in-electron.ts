import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as esbuild from 'esbuild';

const ROOT = resolve(import.meta.dirname, '../../../..');
const ELECTRON_DIR = join(ROOT, 'node_modules/electron');
const RESULT_PREFIX = 'PROBE_RESULT ';

/**
 * Telemetry reaches the SQLite client, whose native module `pnpm install` built
 * for Node, not Electron. It is the one module a probe does not run for real.
 */
const telemetryOff: esbuild.Plugin = {
  name: 'telemetry-off',
  setup(build) {
    build.onResolve({ filter: /^@main\/lib\/telemetry$/ }, () => ({
      path: 'telemetry-off',
      namespace: 'telemetry-off',
    }));
    build.onLoad({ filter: /.*/, namespace: 'telemetry-off' }, () => ({
      contents:
        'export const capture = () => {}; export const checkAndReportDailyActiveUser = async () => {};',
    }));
    build.onResolve({ filter: /\?asset$/ }, (args) => ({ path: args.path, namespace: 'asset' }));
    build.onLoad({ filter: /.*/, namespace: 'asset' }, () => ({ contents: 'export default "";' }));
  },
};

/**
 * Runs a probe — a main-process entry beside this file — in the installed
 * Electron as a production build: the app's own modules and preload, bundled
 * into the `out/` layout they expect. A Linux machine without a display gets a
 * virtual one: Electron's headless platform crashes on the main window's
 * `titleBarOverlay`. The probe's result comes back through `runProbe`
 * (`probe-report.ts`), which also bounds how long it may take.
 */
export async function runInElectron<T>(probe: string, env: Record<string, string>): Promise<T> {
  const appDir = mkdtempSync(join(tmpdir(), 'chord-electron-probe-'));
  try {
    const shared: esbuild.BuildOptions = {
      bundle: true,
      platform: 'node',
      external: ['electron'],
      tsconfig: join(ROOT, 'tsconfig.json'),
      define: { 'import.meta.env': JSON.stringify({ DEV: false }) },
      logLevel: 'error',
    };
    await esbuild.build({
      ...shared,
      entryPoints: [join(import.meta.dirname, probe)],
      outfile: join(appDir, 'out/main/index.cjs'),
      format: 'cjs',
      plugins: [telemetryOff],
    });
    await esbuild.build({
      ...shared,
      entryPoints: [join(ROOT, 'src/preload/index.ts')],
      outfile: join(appDir, 'out/preload/index.mjs'),
      format: 'esm',
    });
    writeFileSync(join(appDir, 'package.json'), '{"name":"probe","main":"out/main/index.cjs"}');
    mkdirSync(join(appDir, 'out/renderer'));
    writeFileSync(join(appDir, 'out/renderer/index.html'), '<!doctype html><title>app</title>');

    const binary = readFileSync(join(ELECTRON_DIR, 'path.txt'), 'utf8').trim();
    const output = await runToExit(
      join(ELECTRON_DIR, 'dist', binary),
      [appDir, '--no-sandbox', `--user-data-dir=${join(appDir, 'user')}`],
      { ...process.env, ...env }
    );
    const line = output.split('\n').find((l) => l.startsWith(RESULT_PREFIX));
    if (!line) throw new Error(`The Electron probe ${probe} reported nothing:\n${output}`);
    return JSON.parse(line.slice(RESULT_PREFIX.length)) as T;
  } finally {
    rmSync(appDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function runToExit(binary: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((done, reject) => {
    const needsDisplay = process.platform === 'linux' && !process.env.DISPLAY;
    const child = needsDisplay
      ? spawn('xvfb-run', ['-a', binary, ...args], { env })
      : spawn(binary, args, { env });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code, signal) => done(`${output}\nexited with ${code ?? signal}`));
  });
}
