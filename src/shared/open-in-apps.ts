import { z } from 'zod';

export type PlatformKey = 'darwin' | 'win32' | 'linux';

/**
 * How an "Open in" app is shown. How it is found and started is the main
 * process's own: `src/main/core/app/open-in/launch-specs.ts`.
 */
type OpenInAppConfigShape = {
  id: string;
  label: string;
  iconPath: (typeof ICON_PATHS)[keyof typeof ICON_PATHS];
  invertInDark?: boolean;
  alwaysAvailable?: boolean;
  hideIfUnavailable?: boolean;
  /** The name and icon where a platform has its own. */
  platforms?: Partial<Record<PlatformKey, { label: string; iconPath: string }>>;
};

const ICON_PATHS = {
  finder: 'finder.png',
  explorer: 'explorer.svg',
  files: 'files.svg',
  cursor: 'cursor.svg',
  vscode: 'vscode.png',
  vscodium: 'vscodium.png',
  windsurf: 'windsurf.png',
  xcode: 'xcode.png',
  terminal: 'terminal.png',
  warp: 'warp.svg',
  iterm2: 'iterm2.png',
  ghostty: 'ghostty.png',
  kitty: 'kitty.png',
  zed: 'zed.png',
  'intellij-idea': 'intellij-idea.svg',
  'android-studio': 'android-studio.svg',
  webstorm: 'webstorm.svg',
  pycharm: 'pycharm.svg',
  rustrover: 'rustrover.svg',
  kiro: 'kiro.png',
  antigravity: 'antigravity.png',
} as const;

const _OPEN_IN_APPS = {
  finder: {
    id: 'finder',
    label: 'Finder',
    iconPath: ICON_PATHS.finder,
    alwaysAvailable: true,
    platforms: {
      win32: { label: 'Explorer', iconPath: ICON_PATHS.explorer },
      linux: { label: 'Files', iconPath: ICON_PATHS.files },
    },
  },
  cursor: {
    id: 'cursor',
    label: 'Cursor',
    iconPath: ICON_PATHS.cursor,
    invertInDark: true,
  },
  vscode: {
    id: 'vscode',
    label: 'VS Code',
    iconPath: ICON_PATHS.vscode,
  },
  vscodium: {
    id: 'vscodium',
    label: 'VSCodium',
    iconPath: ICON_PATHS.vscodium,
  },
  windsurf: {
    id: 'windsurf',
    label: 'Windsurf',
    iconPath: ICON_PATHS.windsurf,
  },
  xcode: {
    id: 'xcode',
    label: 'Xcode',
    iconPath: ICON_PATHS.xcode,
  },
  terminal: {
    id: 'terminal',
    label: 'Terminal',
    iconPath: ICON_PATHS.terminal,
    alwaysAvailable: true,
  },
  warp: {
    id: 'warp',
    label: 'Warp',
    iconPath: ICON_PATHS.warp,
  },
  iterm2: {
    id: 'iterm2',
    label: 'iTerm2',
    iconPath: ICON_PATHS.iterm2,
  },
  ghostty: {
    id: 'ghostty',
    label: 'Ghostty',
    iconPath: ICON_PATHS.ghostty,
  },
  kitty: {
    id: 'kitty',
    label: 'Kitty',
    iconPath: ICON_PATHS.kitty,
  },
  zed: {
    id: 'zed',
    label: 'Zed',
    iconPath: ICON_PATHS.zed,
  },
  kiro: {
    id: 'kiro',
    label: 'Kiro',
    iconPath: ICON_PATHS.kiro,
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    iconPath: ICON_PATHS.antigravity,
  },
  'intellij-idea': {
    id: 'intellij-idea',
    label: 'IntelliJ IDEA',
    iconPath: ICON_PATHS['intellij-idea'],
    hideIfUnavailable: true,
  },
  'android-studio': {
    id: 'android-studio',
    label: 'Android Studio',
    iconPath: ICON_PATHS['android-studio'],
    hideIfUnavailable: true,
  },
  webstorm: {
    id: 'webstorm',
    label: 'WebStorm',
    iconPath: ICON_PATHS.webstorm,
    hideIfUnavailable: true,
  },
  pycharm: {
    id: 'pycharm',
    label: 'PyCharm',
    iconPath: ICON_PATHS.pycharm,
    hideIfUnavailable: true,
  },
  rustrover: {
    id: 'rustrover',
    label: 'RustRover',
    iconPath: ICON_PATHS.rustrover,
    hideIfUnavailable: true,
  },
} satisfies Record<string, OpenInAppConfigShape>;

export type OpenInAppId = keyof typeof _OPEN_IN_APPS;

export type OpenInAppConfig = OpenInAppConfigShape & { id: OpenInAppId };

// Re-export as a properly typed Record so Object.values() yields OpenInAppConfig[]
// and app.id is narrowed to OpenInAppId throughout the codebase.
export const OPEN_IN_APPS: Record<OpenInAppId, OpenInAppConfig> = _OPEN_IN_APPS as Record<
  OpenInAppId,
  OpenInAppConfig
>;

export const OPEN_IN_APP_IDS = Object.keys(OPEN_IN_APPS) as [OpenInAppId, ...OpenInAppId[]];

export const openInAppIdSchema = z.enum(OPEN_IN_APP_IDS);

export function getAppById(id: string): OpenInAppConfig | undefined {
  return isValidOpenInAppId(id) ? OPEN_IN_APPS[id] : undefined;
}

export function isValidOpenInAppId(value: unknown): value is OpenInAppId {
  return typeof value === 'string' && Object.hasOwn(OPEN_IN_APPS, value);
}

export function getResolvedLabel(app: OpenInAppConfigShape, platform: PlatformKey): string {
  return app.platforms?.[platform]?.label || app.label;
}

export function getResolvedIconPath(app: OpenInAppConfigShape, platform: PlatformKey): string {
  return app.platforms?.[platform]?.iconPath || app.iconPath;
}
