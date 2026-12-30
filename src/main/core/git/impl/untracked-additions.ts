import path from 'node:path';
import type { IExecutionContext } from '@main/core/execution-context/types';
import { FileSystemErrorCodes, type FileSystemProvider } from '@main/core/fs/types';
import { countAddedLines, countFileAddedLines, isBinaryContent } from '../untracked-line-counts';
import { MAX_DIFF_CONTENT_BYTES } from './git-utils';

/** Another host reads through a link, so a link to a folder arrives as a folder. Git keeps it as one line. */
const LINK_LINES = 1;

async function readRemoteAdditions(fs: FileSystemProvider, filePath: string): Promise<number> {
  const { content, truncated } = await fs.read(filePath, MAX_DIFF_CONTENT_BYTES);
  const read = Buffer.from(content);
  if (truncated && !isBinaryContent(read)) {
    throw new Error('the file is too large to count its lines on another host');
  }
  return countAddedLines(read);
}

/**
 * The lines a new file adds, counted by the rule the Changes tab and the
 * sidebar use. A file deleted since git listed it adds none. Throws when the
 * lines could not be counted, which is not the same as none: on another host
 * a missing file may also be a link with no target, so it is not known.
 */
export async function readUntrackedAdditions(
  ctx: IExecutionContext,
  fs: FileSystemProvider,
  filePath: string
): Promise<number> {
  try {
    if (ctx.supportsLocalSpawn) {
      return await countFileAddedLines(path.resolve(ctx.root ?? '', filePath));
    }
    return await readRemoteAdditions(fs, filePath);
  } catch (error) {
    const { code } = error as { code?: unknown };
    if (code === 'ENOENT') return 0;
    if (code === FileSystemErrorCodes.IS_DIRECTORY) return LINK_LINES;
    throw error;
  }
}
