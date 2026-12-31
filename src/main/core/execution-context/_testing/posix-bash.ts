import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';

/**
 * A POSIX bash to stand in for the remote host's shell. On Windows `bash` on
 * PATH is often WSL's launcher, so use the one Git for Windows ships.
 */
export function posixBash(): string {
  if (process.platform !== 'win32') return 'bash';
  const execPath = execFileSync(GIT_EXECUTABLE, ['--exec-path'], { encoding: 'utf8' }).trim();
  // <git>/mingw64/libexec/git-core → <git>/bin/bash.exe
  return path.join(execPath, '..', '..', '..', 'bin', 'bash.exe');
}
