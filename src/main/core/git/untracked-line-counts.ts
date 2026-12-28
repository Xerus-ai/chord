import { execFile } from 'node:child_process';
import { lstat, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;
const LIST_MAX_BUFFER = 32 * 1024 * 1024;
// git's own test for "binary": a NUL in the first 8000 bytes.
const BINARY_SNIFF_BYTES = 8000;

export interface UntrackedLineCount {
  name: string;
  added: number;
}

/** git's own test for a binary file: a NUL among its first bytes. */
export function isBinaryContent(content: Buffer): boolean {
  return content.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

/**
 * Lines git would count as added for a new file: a last line without a
 * newline still counts, and a binary counts none.
 */
export function countAddedLines(content: Buffer): number {
  if (isBinaryContent(content) || content.length === 0) return 0;
  let lines = 0;
  for (const byte of content) if (byte === 0x0a) lines += 1;
  return content[content.length - 1] === 0x0a ? lines : lines + 1;
}

const CHUNK_BYTES = 64 * 1024;
/** A file past this size is counted again only once it changed: its readers poll. */
const REMEMBERED_FROM_BYTES = 512 * 1024;
const REMEMBERED_FILES = 100;
const rememberedCounts = new Map<string, { size: number; mtimeMs: number; added: number }>();

/**
 * `countAddedLines` of a file on disk, read in chunks so a large log is never
 * held whole, and no further than the sniff when it is binary.
 */
export async function countFileAddedLines(absolutePath: string): Promise<number> {
  // Git keeps a link as its target's path, one line; the target may be a folder.
  if ((await lstat(absolutePath)).isSymbolicLink()) return 1;
  const file = await open(absolutePath, 'r');
  try {
    const { size, mtimeMs } = await file.stat();
    const remembered = rememberedCounts.get(absolutePath);
    if (remembered?.size === size && remembered.mtimeMs === mtimeMs) return remembered.added;

    const chunk = Buffer.alloc(CHUNK_BYTES);
    let lines = 0;
    let last = 0x0a;
    for (let position = 0; ; ) {
      const { bytesRead } = await file.read(chunk, 0, CHUNK_BYTES, position);
      if (bytesRead === 0) break;
      const read = chunk.subarray(0, bytesRead);
      if (position === 0 && isBinaryContent(read)) return 0;
      for (const byte of read) if (byte === 0x0a) lines += 1;
      last = read[bytesRead - 1]!;
      position += bytesRead;
    }
    const added = last === 0x0a ? lines : lines + 1;
    rememberedCounts.delete(absolutePath);
    if (size >= REMEMBERED_FROM_BYTES) {
      rememberedCounts.set(absolutePath, { size, mtimeMs, added });
      const [oldest] = rememberedCounts.keys();
      if (rememberedCounts.size > REMEMBERED_FILES) rememberedCounts.delete(oldest!);
    }
    return added;
  } finally {
    await file.close();
  }
}

/**
 * Every untracked, not-ignored file under `repoPath` (each file of a new
 * folder, not the folder) with the lines it adds — what `git diff --numstat`
 * reports for it once added, binaries as 0. `git diff` never sees untracked
 * files, so without this a new file read as +0 in the Changes tab and an item
 * whose only change was new files showed no +/− in the sidebar
 * (devstation-ui4). A nested repository has no files of this checkout and is
 * left out, as `StatusParser` leaves it out. A file deleted between the
 * listing and its read is no longer a change and is left out; any other
 * failure throws.
 */
export async function readUntrackedLineCounts(repoPath: string): Promise<UntrackedLineCount[]> {
  const { stdout } = await execFileAsync(
    GIT_EXECUTABLE,
    ['ls-files', '--others', '--exclude-standard', '-z'],
    { cwd: repoPath, timeout: GIT_TIMEOUT_MS, maxBuffer: LIST_MAX_BUFFER }
  );
  // Git lists a nested repository as its folder, `dir/`, and never the files in it.
  const names = stdout.split('\0').filter((name) => name !== '' && !name.endsWith('/'));

  const counts = await Promise.all(
    names.map(async (name): Promise<UntrackedLineCount | null> => {
      try {
        return { name, added: await countFileAddedLines(resolve(repoPath, name)) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    })
  );
  return counts.filter((count): count is UntrackedLineCount => count !== null);
}
