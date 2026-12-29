import type { OpenInAppId, PlatformKey } from '@shared/open-in-apps';
import type { PosixLaunchSpec } from './posix-launch';
import {
  appleScriptSsh,
  ghosttySsh,
  kittySsh,
  remoteEditorUrl,
  warpSsh,
  type RemoteLauncher,
} from './remote-launch';
import type { WindowsLaunch } from './windows-launch';

/** How one app is found and started, per platform. A missing platform is one it does not run on. */
export type AppLaunchSpec = {
  darwin?: PosixLaunchSpec;
  linux?: PosixLaunchSpec;
  /** Tried in order; the first installed one opens the folder. */
  win32?: WindowsLaunch[];
  /** For a folder on an SSH host. */
  remote?: Partial<Record<PlatformKey, RemoteLauncher>>;
};

const windowsEditor = (...programs: string[]): WindowsLaunch[] =>
  programs.map((program) => ({ program, args: (path) => [path] }));

const linuxEditor = (...programs: string[]): PosixLaunchSpec => ({
  commands: programs.map((program) => `${program} {{path}}`),
  checkCommands: programs,
});

/** An editor whose remote folders open by URL, which the OS routes the same way everywhere. */
const onEveryPlatform = (launcher: RemoteLauncher) => ({
  darwin: launcher,
  linux: launcher,
  win32: launcher,
});

/** A JetBrains-style IDE: `<command>64.exe` on Windows, `<command>` where a script was installed. */
const ide = (appName: string, bundleId: string, command: string): AppLaunchSpec => ({
  darwin: {
    commands: [`open -a "${appName}" {{path}}`],
    bundleIds: [bundleId],
    appNames: [appName],
  },
  win32: windowsEditor(`${command}64`, command),
  linux: linuxEditor(command),
});

export const LAUNCH_SPECS: Record<OpenInAppId, AppLaunchSpec> = {
  finder: {
    darwin: { commands: ['open {{path}}'] },
    win32: [{ program: 'explorer', args: (path) => [path] }],
    linux: { commands: ['xdg-open {{path}}'] },
  },
  cursor: {
    darwin: {
      commands: ['command -v cursor >/dev/null 2>&1 && cursor .', 'open -a "Cursor" .'],
      checkCommands: ['cursor'],
      appNames: ['Cursor'],
    },
    win32: windowsEditor('cursor'),
    linux: linuxEditor('cursor'),
    remote: onEveryPlatform(remoteEditorUrl('cursor')),
  },
  vscode: {
    darwin: {
      commands: [
        'command -v code >/dev/null 2>&1 && code {{path}}',
        'open -n -b com.microsoft.VSCode --args {{path}}',
        'open -n -a "Visual Studio Code" {{path}}',
      ],
      checkCommands: ['code'],
      bundleIds: ['com.microsoft.VSCode', 'com.microsoft.VSCodeInsiders'],
      appNames: ['Visual Studio Code'],
    },
    win32: windowsEditor('code', 'code-insiders'),
    linux: linuxEditor('code', 'code-insiders'),
    remote: onEveryPlatform(remoteEditorUrl('vscode')),
  },
  vscodium: {
    darwin: {
      commands: [
        'command -v codium >/dev/null 2>&1 && codium {{path}}',
        'open -n -b com.vscodium --args {{path}}',
        'open -n -a "VSCodium" {{path}}',
      ],
      checkCommands: ['codium'],
      bundleIds: ['com.vscodium'],
      appNames: ['VSCodium'],
    },
    win32: windowsEditor('codium'),
    linux: linuxEditor('codium'),
    remote: onEveryPlatform(remoteEditorUrl('vscodium')),
  },
  windsurf: {
    darwin: {
      commands: [
        'command -v windsurf >/dev/null 2>&1 && windsurf {{path}}',
        'open -n -b com.exafunction.windsurf --args {{path}}',
        'open -n -a "Windsurf" {{path}}',
      ],
      checkCommands: ['windsurf'],
      bundleIds: ['com.exafunction.windsurf'],
      appNames: ['Windsurf'],
    },
    win32: windowsEditor('windsurf'),
    linux: linuxEditor('windsurf'),
  },
  xcode: {
    darwin: {
      commands: [
        'command -v xed >/dev/null 2>&1 && xed {{path}}',
        'open -n -b com.apple.dt.Xcode --args {{path}}',
        'open -n -a "Xcode" {{path}}',
      ],
      checkCommands: ['xed'],
      bundleIds: ['com.apple.dt.Xcode'],
      appNames: ['Xcode'],
    },
  },
  terminal: {
    darwin: { commands: ['open -a Terminal {{path}}'] },
    win32: [
      // `wt` reads `;` as the end of a command, `\;` as the character.
      { program: 'wt', appAlias: true, args: (path) => ['-d', path.replaceAll(';', '\\;')] },
      // `start` alone opens a new cmd window in the folder it runs in.
      { program: 'cmd', inTarget: true, args: () => ['/c', 'start'] },
    ],
    linux: {
      commands: [
        'x-terminal-emulator --working-directory={{path}}',
        'gnome-terminal --working-directory={{path}}',
        'konsole --workdir {{path}}',
      ],
    },
    remote: { darwin: appleScriptSsh('Terminal', 'do script') },
  },
  warp: {
    darwin: {
      urls: [
        'warp://action/new_window?path={{path_url}}',
        'warppreview://action/new_window?path={{path_url}}',
      ],
      bundleIds: ['dev.warp.Warp-Stable'],
    },
    remote: { darwin: warpSsh },
  },
  iterm2: {
    darwin: {
      commands: [
        'open -b com.googlecode.iterm2 {{path}}',
        'open -a "iTerm" {{path}}',
        'open -a "iTerm2" {{path}}',
      ],
      bundleIds: ['com.googlecode.iterm2'],
      appNames: ['iTerm', 'iTerm2'],
    },
    remote: { darwin: appleScriptSsh('iTerm', 'create window with default profile command') },
  },
  ghostty: {
    darwin: {
      commands: ['open -b com.mitchellh.ghostty {{path}}', 'open -a "Ghostty" {{path}}'],
      bundleIds: ['com.mitchellh.ghostty'],
      appNames: ['Ghostty'],
    },
    linux: {
      commands: ['ghostty --working-directory={{path}}'],
      checkCommands: ['ghostty'],
    },
    remote: ghosttySsh,
  },
  kitty: {
    darwin: {
      commands: [
        'open -n -b net.kovidgoyal.kitty --args --directory {{path}}',
        'open -na "kitty" --args --directory {{path}}',
      ],
      bundleIds: ['net.kovidgoyal.kitty'],
      appNames: ['kitty'],
    },
    linux: { commands: ['kitty --directory {{path}}'], checkCommands: ['kitty'] },
    remote: kittySsh,
  },
  zed: {
    darwin: {
      commands: ['command -v zed >/dev/null 2>&1 && zed {{path}}', 'open -a "Zed" {{path}}'],
      checkCommands: ['zed'],
      appNames: ['Zed'],
    },
    linux: { commands: ['zed {{path}}', 'xdg-open {{path}}'], checkCommands: ['zed'] },
  },
  kiro: {
    darwin: {
      commands: ['command -v kiro >/dev/null 2>&1 && kiro {{path}}', 'open -a "Kiro" {{path}}'],
      checkCommands: ['kiro'],
      bundleIds: ['dev.kiro.desktop'],
      appNames: ['Kiro'],
    },
    win32: windowsEditor('kiro'),
    linux: linuxEditor('kiro'),
  },
  antigravity: {
    darwin: {
      commands: [
        'command -v antigravity >/dev/null 2>&1 && antigravity {{path}}',
        'open -a "Antigravity" {{path}}',
      ],
      checkCommands: ['antigravity'],
      appNames: ['Antigravity'],
    },
    win32: windowsEditor('antigravity'),
    linux: linuxEditor('antigravity'),
  },
  'intellij-idea': ide('IntelliJ IDEA', 'com.jetbrains.intellij', 'idea'),
  'android-studio': ide('Android Studio', 'com.google.android.studio', 'studio'),
  webstorm: ide('WebStorm', 'com.jetbrains.WebStorm', 'webstorm'),
  pycharm: ide('PyCharm', 'com.jetbrains.pycharm', 'pycharm'),
  rustrover: ide('RustRover', 'com.jetbrains.rustrover', 'rustrover'),
};
