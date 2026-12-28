import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A POSIX machine that looks like another platform to the "Open in" code:
 * `process.platform` reads as asked, PATH holds one folder of stub programs,
 * and ComSpec is a stub too. The stubs are real processes that write down the
 * folder they started in and the arguments they were given, so a suite reads
 * what was launched, not what was asked for. What cmd.exe itself makes of its
 * line is proven on Windows, in `cmd-exe-command-line.test.ts` and the
 * win32-only suite of `open-in-windows.test.ts`.
 */
export interface LaunchRecord {
  program: string;
  cwd: string;
  args: string[];
}

export interface SimulatedPlatform {
  /** The one folder on PATH. */
  bin: string;
  /** A folder the user opens, with the given name. */
  createFolder(name: string): string;
  /** Puts a stub program (`idea64.exe`, `code.cmd`, …) in `dir`, PATH's folder by default. */
  install(fileName: string, dir?: string): void;
  /** What was launched first; null until a stub has run. */
  launched(): LaunchRecord | null;
  restore(): void;
}

const ENV_KEYS = ['PATH', 'PATHEXT', 'ComSpec', 'comspec'] as const;

export function simulatePlatform(name: 'win32' | 'darwin' | 'linux'): SimulatedPlatform {
  const base = mkdtempSync(join(tmpdir(), 'chord-open-in-'));
  const bin = join(base, 'bin');
  const record = join(base, 'record');
  mkdirSync(bin);

  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform has no descriptor');
  const savedEnv = ENV_KEYS.map((key) => [key, process.env[key]] as const);

  const install = (fileName: string, dir = bin): void => {
    // `mv` publishes the record whole; `-n` keeps the first launch.
    writeFileSync(
      join(dir, fileName),
      [
        '#!/bin/sh',
        `{ printf '%s\\0' '${fileName}' "$PWD" "$@"; } > '${record}'.$$`,
        `/bin/mv -n '${record}'.$$ '${record}'`,
        '',
      ].join('\n'),
      { mode: 0o755 }
    );
  };

  const comSpec = join(base, 'comspec.exe');
  install('comspec.exe', base);
  Object.defineProperty(process, 'platform', { ...platform, value: name });
  process.env.PATH = bin;
  process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
  process.env.ComSpec = comSpec;
  process.env.comspec = comSpec;

  return {
    bin,
    install,
    createFolder(name) {
      const dir = join(base, name);
      mkdirSync(dir);
      return dir;
    },
    launched() {
      if (!existsSync(record)) return null;
      const [program, cwd, ...args] = readFileSync(record, 'utf8').split('\0').slice(0, -1);
      return { program, cwd, args };
    },
    restore() {
      Object.defineProperty(process, 'platform', platform);
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(base, { recursive: true, force: true });
    },
  };
}
