import { lstat, readFile, readlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * The contents git would store for a path it listed in a checkout. Git keeps a
 * link as the path it points to, so reading through one returns a file the
 * checkout does not hold, from anywhere on the disk (devstation-tv8n.261).
 * Null when a folder on the way is a link: the file is then not in this
 * checkout, though git may still name it, as after a staged folder was
 * replaced by a link.
 */
export async function readWorkingTreeFile(
  repoPath: string,
  filePath: string
): Promise<Buffer | null> {
  for (let folder = dirname(filePath); folder !== '.'; folder = dirname(folder)) {
    if ((await lstat(join(repoPath, folder))).isSymbolicLink()) return null;
  }
  const absolute = join(repoPath, filePath);
  if ((await lstat(absolute)).isSymbolicLink()) return readlink(absolute, { encoding: 'buffer' });
  return readFile(absolute);
}
