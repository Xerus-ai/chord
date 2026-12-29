import { lstat, readFile, readlink } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { relativeInside } from '@main/utils/path-containment';

/**
 * A checkout file's text as git would record it now, '' when there is none.
 *
 * Git keeps a link as its target's path and never looks past one, so a link
 * reads as where it leads and a file below a linked folder is not in the
 * checkout. Following either would show a file git does not track, which may
 * lie anywhere on the disk.
 */
export async function readWorkingTreeFile(repoPath: string, filePath: string): Promise<string> {
  const relative = relativeInside(repoPath, resolve(repoPath, filePath));
  if (!relative) throw new Error(`readWorkingTreeFile: ${filePath} is outside the checkout`);

  const names = relative.split(sep);
  let current = repoPath;
  try {
    for (const [depth, name] of names.entries()) {
      current = join(current, name);
      if (!(await lstat(current)).isSymbolicLink()) continue;
      const isFileItself = depth === names.length - 1;
      return isFileItself ? (await readlink(current)).split(sep).join('/') : '';
    }
    return await readFile(current, 'utf-8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // ENOTDIR: the folder it was in is a file now.
    if (code === 'ENOENT' || code === 'ENOTDIR') return '';
    throw error;
  }
}
