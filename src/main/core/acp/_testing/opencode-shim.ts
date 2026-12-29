import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Lets a suite run the real ACP launch against its own agent: `opencode acp`
 * is found on the PATH of the lane environment, so a PATH that leads to this
 * executable starts `script` instead of an installed OpenCode.
 *
 * Makes the directory `bin`, holding an `opencode` that runs `script` with node.
 */
export function writeOpencodeShim(bin: string, script: string): string {
  mkdirSync(bin);
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'opencode.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    const shim = join(bin, 'opencode');
    writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(shim, 0o755);
  }
  return bin;
}

/** The lane environment: this process's PATH with `bin` first, under the key the OS uses. */
export function laneEnvWithPathFirst(bin: string): Record<string, string> {
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  return { [key]: `${bin}${delimiter}${process.env[key] ?? ''}` };
}
