import { sep } from 'node:path';
import { relativeInside } from '@main/utils/path-containment';

/**
 * A file's path relative to the repo checkout, spelled with forward slashes as
 * the repo file list spells it — how an artifact's tab and the Files tab find
 * each other (design 2026-09-26 §3). Null for a file outside the repo (a plan
 * stored in the profile), for the repo directory itself, or without either.
 */
export function toRepoRelativePath(
  filePath: string | null,
  repoPath: string | null
): string | null {
  if (!filePath || !repoPath) return null;
  const rel = relativeInside(repoPath, filePath);
  return rel ? rel.split(sep).join('/') : null;
}
