// The vitest config Stryker runs (stryker.config.mjs): the main config without the projects the
// mutation job cannot run. `node-codex` drives an installed codex (CI's test-node job leaves it out
// too) and `deploy-db` needs a real database; with `related: true` a change reaching them would pull
// their suites into the dry run, which then fails. `browser` stays: the job installs Chromium, and
// renderer code its suites cover would otherwise read as untested (devstation-2dgv.132). A config
// with no projects (scripts/mutation.test.ts's toy) has nothing to leave out.
// Stryker runs the test files in worker threads of one process. The file watcher's native module
// registers once per process: when the first worker that loaded it ends, the next one fails with
// "Module did not self-register" and the dry run with it. Held here, on the main thread, it stays.
import '@parcel/watcher';
import { defineConfig } from 'vitest/config';
import base from './vitest.config';

const EXCLUDED = ['node-codex', 'deploy-db'];

const projectName = (p: unknown): string | undefined =>
  typeof p === 'object' && p !== null && 'test' in p
    ? (p as { test?: { name?: string } }).test?.name
    : undefined;

const projects = base.test?.projects?.filter((p) => !EXCLUDED.includes(projectName(p) ?? ''));

export default defineConfig(projects ? { ...base, test: { ...base.test, projects } } : base);
