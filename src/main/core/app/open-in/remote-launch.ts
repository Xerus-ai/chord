import { shell } from 'electron';
import {
  buildRemoteEditorUrl,
  buildRemoteSshCommand,
  buildRemoteTerminalExecArgs,
} from '@main/utils/remoteOpenIn';
import { escapeAppleScriptString, execFileCommand } from '../utils';

/** A folder on an SSH host. */
export type RemoteTarget = {
  host: string;
  username: string;
  port: number;
  targetPath: string;
};

/** A URL the OS hands to the app, or programs to try in order. */
export type RemoteLaunch = { url: string } | { attempts: { file: string; args: string[] }[] };

export type RemoteLauncher = (target: RemoteTarget) => RemoteLaunch;

export const remoteEditorUrl =
  (scheme: Parameters<typeof buildRemoteEditorUrl>[0]): RemoteLauncher =>
  ({ host, username, targetPath }) => ({
    url: buildRemoteEditorUrl(scheme, host, username, targetPath),
  });

/** A macOS terminal driven by AppleScript: `verb` is its command that runs a shell line. */
export const appleScriptSsh =
  (appName: string, verb: string): RemoteLauncher =>
  (target) => {
    const command = escapeAppleScriptString(buildRemoteSshCommand(target));
    const script = `tell application "${appName}" to ${verb} "${command}"`;
    const activate = `tell application "${appName}" to activate`;
    return { attempts: [{ file: 'osascript', args: ['-e', script, '-e', activate] }] };
  };

export const warpSsh: RemoteLauncher = (target) => ({
  url: `warp://action/new_window?cmd=${encodeURIComponent(buildRemoteSshCommand(target))}`,
});

/** A terminal that takes the ssh command as its own arguments, after `prefix`. */
function terminalSsh(app: { name: string; bundleId: string; program: string; prefix: string[] }): {
  darwin: RemoteLauncher;
  linux: RemoteLauncher;
} {
  const programAttempt = (target: RemoteTarget) => ({
    file: app.program,
    args: [...app.prefix, ...buildRemoteTerminalExecArgs(target)],
  });
  return {
    darwin: (target) => {
      const direct = programAttempt(target);
      return {
        attempts: [
          { file: 'open', args: ['-n', '-b', app.bundleId, '--args', ...direct.args] },
          { file: 'open', args: ['-na', app.name, '--args', ...direct.args] },
          direct,
        ],
      };
    },
    linux: (target) => ({ attempts: [programAttempt(target)] }),
  };
}

export const ghosttySsh = terminalSsh({
  name: 'Ghostty',
  bundleId: 'com.mitchellh.ghostty',
  program: 'ghostty',
  prefix: ['-e'],
});

export const kittySsh = terminalSsh({
  name: 'kitty',
  bundleId: 'net.kovidgoyal.kitty',
  program: 'kitty',
  prefix: [],
});

export async function launchRemote(launch: RemoteLaunch): Promise<void> {
  if ('url' in launch) {
    await shell.openExternal(launch.url);
    return;
  }
  let lastError: unknown = null;
  for (const { file, args } of launch.attempts) {
    try {
      await execFileCommand(file, args);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
