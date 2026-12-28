import { z } from 'zod';
import { RUN_MODES } from '@shared/run-scripts';
import { DEFAULT_FILES_TO_COPY } from './settings/schema';

/**
 * The shape of `.chord.json`. Its rules (non-empty branch, run script ids) stay
 * with `project.settings.update`, which answers `invalid-settings`.
 */
const projectSettingsShape = z.strictObject({
  baseBranch: z.string().optional(),
  remote: z.string().optional(),
  filesToCopy: z.array(z.string()).optional().default(DEFAULT_FILES_TO_COPY),
  shellSetup: z.string().optional(),
  tmux: z.boolean().optional(),
  runMode: z.enum(RUN_MODES).optional(),
  scripts: z
    .strictObject({
      setup: z.string().optional(),
      run: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
      test: z.string().optional(),
      teardown: z.string().optional(),
    })
    .optional(),
});

const idArgs = z.tuple([z.string()]);
const pathArgs = z.tuple([z.string()]);
/** A path on the host and the SSH connection it is reached over. */
const sshPathArgs = z.tuple([z.string(), z.string()]);

export const projectArgSchemas = {
  createLocalProject: z.tuple([
    z.strictObject({
      id: z.string().optional(),
      path: z.string(),
      name: z.string(),
      initGitRepository: z.boolean().optional(),
    }),
  ]),
  createSshProject: z.tuple([
    z.strictObject({
      id: z.string().optional(),
      name: z.string(),
      path: z.string(),
      connectionId: z.string(),
      initGitRepository: z.boolean().optional(),
    }),
  ]),
  getLocalProjectPathStatus: pathArgs,
  getSshProjectPathStatus: sshPathArgs,
  getProjects: z.tuple([]),
  deleteProject: idArgs,
  getLocalProjectByPath: pathArgs,
  getSshProjectByPath: sshPathArgs,
  getProjectSettings: idArgs,
  updateProjectSettings: z.tuple([z.string(), projectSettingsShape]),
  updateProjectConnection: z.tuple([z.string(), z.string()]),
  getProjectBootstrapStatus: idArgs,
  openProject: idArgs,
};
