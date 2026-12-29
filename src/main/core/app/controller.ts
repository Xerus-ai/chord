import { createRPCController } from '@shared/ipc/rpc';
import { CHORD_DOCS_URL, CHORD_ISSUES_URL, CHORD_PRIVACY_URL, CHORD_TERMS_URL } from '@shared/urls';
import {
  applyWindowChromeTheme,
  isMainWindowFullScreen,
  type WindowChromeTheme,
} from '@main/app/window';
import { capture } from '@main/lib/telemetry';
import { appArgSchemas } from './controller-args';
import { desktopCompatibilityService } from './desktop-compatibility-service';
import { featureFlagsStore } from './feature-flags';
import { openInService, type OpenInArgs } from './open-in/open-in-service';
import { appService } from './service';

const handlers = {
  openExternal: async (url: string) => {
    try {
      await appService.openExternal(url);
      capture('open_in_external', { app: 'browser' });
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  clipboardWriteText: async (text: string) => {
    try {
      await appService.clipboardWriteText(text);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  openIn: async (args: OpenInArgs) => {
    try {
      await openInService.openIn(args);
      capture('open_in_external', { app: args.app });
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  checkInstalledApps: () => openInService.checkInstalledApps(),
  listInstalledFonts: async (args?: { refresh?: boolean }) => {
    const { fonts, cached, error } = await appService.listInstalledFonts(args?.refresh);
    return { success: !error, fonts, cached, ...(error ? { error } : {}) };
  },
  openSelectDirectoryDialog: (args: { title: string; message: string }) =>
    appService.openSelectDirectoryDialog(args),
  /**
   * The public-facing URLs the renderer links to. They live in main-process
   * env (`CHORD_*_URL`), which `import.meta.env` cannot reach, so the renderer
   * reads them here instead of carrying its own copies.
   */
  getPublicUrls: () => ({
    docs: CHORD_DOCS_URL,
    terms: CHORD_TERMS_URL,
    privacy: CHORD_PRIVACY_URL,
    issues: CHORD_ISSUES_URL,
  }),
  getAppVersion: () => appService.getCachedAppVersion(),
  getDesktopCompatibility: () => desktopCompatibilityService.getState(),
  getFeatureFlags: () => featureFlagsStore.get(),
  getElectronVersion: () => process.versions.electron,
  getPlatform: () => process.platform,
  isWindowFullScreen: () => isMainWindowFullScreen(),
  setWindowChromeTheme: (theme: WindowChromeTheme) => applyWindowChromeTheme(theme),
};

export const appController = createRPCController(handlers, appArgSchemas);
