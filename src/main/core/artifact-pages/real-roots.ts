import { realpathSync } from 'node:fs';
import { realPathOrNull } from '@main/core/utils/real-path';
import { relativeInside } from '@main/utils/path-containment';

/** Whether a link leads to `folder`. A Windows short name or `subst` drive is not one. */
function isReachedByLink(folder: string): boolean {
  const followed = realPathOrNull(folder, realpathSync);
  return followed !== null && relativeInside(folder, followed) !== '';
}

/**
 * A page's roots (its repository, then its own folder) as the disk names them, for `isPathInside`
 * against real paths. The repository may be registered through a link. The page's folder may not:
 * a link the repository holds would make a folder outside it a root. One that is gone contains
 * nothing; one that cannot be read fails the page with its own error.
 */
export function realRoots([repository, ...folders]: string[]): string[] {
  return [repository, ...folders.filter((folder) => !isReachedByLink(folder))].flatMap(
    (root) => realPathOrNull(root) ?? []
  );
}
