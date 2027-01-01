export type ArtifactStatus = 'draft' | 'in_review' | 'approved' | 'built';

/**
 * An `artifacts` row as RPC returns it. The table is main's (`schema-artifacts.ts`);
 * shared-row-shapes.test.ts holds the two equal.
 */
export interface ArtifactRow {
  id: string;
  workItemId: string;
  filePath: string;
  name: string;
  contentType: string;
  type: string;
  content: string;
  status: string;
  cloudId: string | null;
  syncedAt: number | null;
  createdAt: number;
  updatedAt: number;
}
