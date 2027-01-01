import { spawnSync } from 'node:child_process';

/** The 8.3 name Windows gives `folder` (`C:\Users\RUNNER~1`), as cmd.exe spells it. */
export function shortNameOf(folder: string): string {
  const result = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${folder}") do @echo %~sI`], {
    encoding: 'utf8',
    windowsVerbatimArguments: true,
  });
  if (result.status !== 0) throw new Error(`cmd.exe: ${result.stderr}`);
  return result.stdout.trim();
}
