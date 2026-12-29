import { z } from 'zod';
import type { ToolCallKind } from './chat-types';

/**
 * What each message type needs from its `metadata` column. Rows also come from
 * other clients through the cloud, so a field is checked before it is drawn: a
 * required one is what the card cannot be drawn without, an optional one is
 * absent on older rows.
 */

/** A field older rows lack; an explicit null reads the same as absent. */
function optional<T extends z.ZodType>(schema: T) {
  return schema.nullish().transform((value) => value ?? undefined);
}

const TOOL_KINDS: ReadonlySet<string> = new Set<ToolCallKind>([
  'read',
  'edit',
  'execute',
  'search',
  'fetch',
  'unknown',
]);

function isToolCallKind(kind: string): kind is ToolCallKind {
  return TOOL_KINDS.has(kind);
}

export const toolCallMetadataSchema = z.object({
  callId: optional(z.string()),
  name: optional(z.string()),
  status: optional(z.enum(['pending', 'in_progress', 'completed', 'failed'])),
  // The kind only picks an icon, so one this build does not know is no reason
  // to lose the row.
  kind: optional(z.string()).transform(
    (kind): ToolCallKind => (kind !== undefined && isToolCallKind(kind) ? kind : 'unknown')
  ),
  content: optional(z.array(z.object({ text: optional(z.string()) }))),
});

export const permissionMetadataSchema = z.object({
  requestId: z.string(),
  name: z.string(),
  title: optional(z.string()),
  /** The tool's own input: its shape is the tool's, so only the object is checked. */
  input: optional(z.record(z.string(), z.unknown())),
  options: optional(
    z.array(z.object({ optionId: z.string(), name: z.string(), kind: z.string() }))
  ),
});

const planStepSchema = z.object({
  text: z.string(),
  completed: optional(z.boolean()),
  status: optional(z.string()),
});

export const planMetadataSchema = z.object({ entries: z.array(planStepSchema) });

export const planApprovalMetadataSchema = z.object({
  artifactId: optional(z.string()),
  planItemId: optional(z.string()),
  requestId: optional(z.string()),
  title: optional(z.string()),
  overview: optional(z.string()),
  steps: optional(z.array(planStepSchema)),
  status: optional(z.enum(['pending', 'approved', 'rejected', 'adjusted', 'expired'])),
  rationale: optional(z.string()),
  planMarkdown: optional(z.string()),
});

export const fileChangeMetadataSchema = z.object({
  files: z.array(z.object({ name: z.string(), added: z.number(), removed: z.number() })),
});

export const artifactMetadataSchema = z.object({
  artifactId: optional(z.string()),
  title: z.string(),
  meta: optional(z.string()),
  hasApprove: optional(z.boolean()),
});

export const pullRequestMetadataSchema = z.object({
  prNumber: z.number(),
  title: z.string(),
  branch: z.string(),
  targetBranch: z.string(),
  added: z.number(),
  removed: z.number(),
  checksText: optional(z.string()),
  checksPassed: optional(z.boolean()),
  url: optional(z.string()),
});
