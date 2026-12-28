import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Replace `filePath` with `content` in a single rename, but only while the file still holds
 * `expected` (`undefined`: the file must still be absent). Returns false, leaving the file as
 * it is, when another process changed it since the caller read it; the caller re-reads and
 * retries.
 *
 * Readers never see a half-written file: the content goes to a temp file next to the target
 * (same filesystem, so the rename is atomic) with the target's permissions, and a symlinked
 * path is written through to the file it points at, keeping the link.
 *
 * Limits: the re-check and the rename are two system calls, so a writer that replaces the file
 * in the moment between them is still overwritten; only a lock every writer honours closes
 * that window. Replacing by rename also gives the file a new inode, so hard links to the old
 * one keep the old content, and the new file is owned by this process's user.
 */
export async function replaceFileIfUnchanged(
  filePath: string,
  expected: string | undefined,
  content: string
): Promise<boolean> {
  const target = await resolveSymlinkTarget(filePath);
  const mode = await readFileMode(target);
  const tempPath = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  let replaced = false;
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf-8', mode: mode ?? 0o666 });
    // writeFile's mode is filtered by the umask; set the target's mode exactly.
    if (mode !== undefined) await fs.chmod(tempPath, mode);
    if ((await readFileIfExists(target)) === expected) {
      await fs.rename(tempPath, target);
      replaced = true;
    }
  } catch (err: unknown) {
    await removeTempFileAfter(err, tempPath);
    throw err;
  }
  if (!replaced) await fs.rm(tempPath, { force: true });
  return replaced;
}

/** Remove the temp file after `cause`; a cleanup failure is reported together with it. */
async function removeTempFileAfter(cause: unknown, tempPath: string): Promise<void> {
  try {
    await fs.rm(tempPath, { force: true });
  } catch (cleanupError: unknown) {
    throw new AggregateError(
      [cause, cleanupError],
      `${cause instanceof Error ? cause.message : String(cause)} (and removing ${tempPath} failed)`,
      { cause }
    );
  }
}

export async function readFileIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch (err: unknown) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

async function resolveSymlinkTarget(filePath: string): Promise<string> {
  try {
    return await fs.realpath(filePath);
  } catch (err: unknown) {
    if (isNotFound(err)) return filePath;
    throw err;
  }
}

async function readFileMode(filePath: string): Promise<number | undefined> {
  try {
    return (await fs.stat(filePath)).mode & 0o7777;
  } catch (err: unknown) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

function isNotFound(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === 'ENOENT';
}
