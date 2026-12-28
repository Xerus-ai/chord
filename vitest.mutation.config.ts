// The vitest config Stryker runs (stryker.config.mjs): the main config with only the projects the CI
// `test node projects` job runs. `node-codex` drives an installed codex and `browser` needs Chromium,
// neither of which the mutation job has, and `deploy-db` needs a real database; with `related: true`
// a change reaching them would pull their suites into the dry run, which then fails (devstation-2dgv.132).
import { defineConfig } from 'vitest/config';
import base from './vitest.config';

const MUTATION_PROJECTS = ['node', 'node-lane-runs', 'node-solo', 'server'];

const projects = (base.test?.projects ?? []).filter(
  (p) =>
    typeof p === 'object' &&
    p !== null &&
    'test' in p &&
    MUTATION_PROJECTS.includes(p.test?.name ?? '')
);
if (projects.length !== MUTATION_PROJECTS.length) {
  throw new Error(
    `vitest.mutation.config.ts: expected projects ${MUTATION_PROJECTS.join(', ')} in vitest.config.ts`
  );
}

export default defineConfig({ ...base, test: { ...base.test, projects } });
