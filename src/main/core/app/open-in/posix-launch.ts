import { exec } from 'node:child_process';
import { shell } from 'electron';
import { buildExternalToolEnv } from '@main/utils/childProcessEnv';
import { quoteShellArg } from '@main/utils/shellEscape';

/** How an app is started and found on macOS or Linux. */
export type PosixLaunchSpec = {
  /** Found by any one of these. */
  checkCommands?: string[];
  bundleIds?: string[];
  appNames?: string[];
} & (
  | {
      /** Shell commands tried in order, in the opened folder; `{{path}}` is the quoted folder. */
      commands: string[];
    }
  | {
      /** URLs tried in order; `{{path_url}}` is the URL-encoded folder. */
      urls: string[];
    }
);

async function openFirstUrl(label: string, urls: string[], target: string): Promise<void> {
  for (const template of urls) {
    try {
      await shell.openExternal(template.replace('{{path_url}}', () => encodeURIComponent(target)));
      return;
    } catch {
      // Not registered: the next URL, and the error below after the last.
    }
  }
  throw new Error(
    `${label} is not installed or its URI scheme is not registered on this platform.`
  );
}

export async function launchOnPosix(
  label: string,
  spec: PosixLaunchSpec,
  target: string
): Promise<void> {
  if ('urls' in spec) return openFirstUrl(label, spec.urls, target);

  // A function, since `replace` expands `$&` and the like in a replacement string.
  const command = spec.commands
    .map((template) => template.replace('{{path}}', () => quoteShellArg(target)))
    .join(' || ');
  await new Promise<void>((resolve, reject) => {
    exec(command, { cwd: target, env: buildExternalToolEnv() }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}
