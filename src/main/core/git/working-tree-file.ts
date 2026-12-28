import { lstat, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The contents of a path git listed in a checkout, with a link read as git
 * keeps it: the path it points to. Reading through a link returns a file the
 * checkout does not hold, from anywhere on the disk (devstation-tv8n.261).
 * Null when a folder on the way is a link: the file is then not in this
 * checkout, though git may still name it, as after a staged folder was
 * replaced by a link.
 */
export async function readWorkingTreeFile(
  repoPath: string,
  filePath: string
): Promise<Buffer | null> {
  const names = filePath.split('/');
  // Outermost first: below a linked folder the rest of the path may not exist.
  for (let depth = 1; depth < names.length; depth += 1) {
    const folder = join(repoPath, ...names.slice(0, depth));
    if ((await lstat(folder)).isSymbolicLink()) return null;
  }
  const absolute = join(repoPath, filePath);
  if ((await lstat(absolute)).isSymbolicLink()) return readlink(absolute, { encoding: 'buffer' });
  return readFile(absolute);
}
