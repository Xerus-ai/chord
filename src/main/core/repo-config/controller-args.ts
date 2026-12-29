import { z } from 'zod';
import { AGENT_PROVIDER_IDS } from '@shared/agent-provider-registry';
import { AGENT_START_MODES } from '@shared/repo-config';
import { RUN_MODES } from '@shared/run-scripts';
import { WORKTREE_SOURCE_VISIBILITIES } from '@shared/worktree-sources';

/**
 * Shape only. An empty script, a relative folder or a bad run script id is the
 * user's to fix: the writes refuse it as an `err` with the message to show,
 * which a refusal here would turn into a throw.
 */
const scriptSchema = z.string().nullable().optional();

const scriptsPatchSchema = z.strictObject({
  setup: scriptSchema,
  run: z
    .union([z.string(), z.record(z.string(), z.string())])
    .nullable()
    .optional(),
  test: scriptSchema,
  teardown: scriptSchema,
});

const gitAiPatchSchema = z.strictObject({
  agent: z.enum(AGENT_PROVIDER_IDS).optional(),
  model: z.string().nullable().optional(),
  instructions: z
    .strictObject({ commit: z.string().optional(), pr: z.string().optional() })
    .optional(),
  prDefaults: z
    .strictObject({
      draft: z.boolean().optional(),
      useTemplate: z.boolean().optional(),
      openAfterCreate: z.boolean().optional(),
    })
    .optional(),
});

const sourceVisibilitySchema = z.enum(WORKTREE_SOURCE_VISIBILITIES).nullable().optional();

const justMePatchSchema = z.strictObject({
  baseBranch: z.string().nullable().optional(),
  agentStart: z.enum(AGENT_START_MODES).nullable().optional(),
  keepLocalBaseUpToDate: z.boolean().nullable().optional(),
  worktreeFolder: z.string().nullable().optional(),
  worktreeSources: z
    .strictObject({ claudeCode: sourceVisibilitySchema, other: sourceVisibilitySchema })
    .optional(),
  hideWorktreeReview: z.boolean().nullable().optional(),
  scripts: scriptsPatchSchema.optional(),
  gitAi: gitAiPatchSchema.nullable().optional(),
  companionRepo: z.strictObject({ path: z.string(), appFolder: z.string() }).nullable().optional(),
});

const teamPatchSchema = z.strictObject({
  baseBranch: z.string().nullable().optional(),
  filesToCopy: z.array(z.string()).nullable().optional(),
  shellSetup: z.string().nullable().optional(),
  runMode: z.enum(RUN_MODES).nullable().optional(),
  scripts: scriptsPatchSchema.optional(),
});

const repoArgs = z.tuple([z.string()]);

export const repoSettingsArgSchemas = {
  get: repoArgs,
  getTrust: repoArgs,
  updateJustMe: z.tuple([z.strictObject({ repoId: z.string(), patch: justMePatchSchema })]),
  writeTeamFile: z.tuple([z.strictObject({ repoId: z.string(), patch: teamPatchSchema })]),
  revokeTrust: repoArgs,
  turnOffAlwaysTrust: repoArgs,
  listLanes: repoArgs,
};
