import { app, clipboard, dialog, shell } from 'electron';
import { appPasteChannel, appRedoChannel, appUndoChannel } from '@shared/events/appEvents';
import { getMainWindow } from '@main/app/window';
import { events } from '@main/lib/events';
import type { IDisposable, IInitializable } from '@main/lib/lifecycle';
import { log } from '@main/lib/logger';
import { listInstalledFontsAll, resolveAppVersion } from './utils';

const FONT_CACHE_TTL_MS = 5 * 60 * 1_000;

class AppService implements IInitializable, IDisposable {
  private cachedAppVersion: string | null = null;
  private cachedAppVersionPromise: Promise<string> | null = null;
  private cachedInstalledFonts: { fonts: string[]; fetchedAt: number } | null = null;
  private _unsubscribes: Array<() => void> = [];

  initialize(): void {
    void this.getCachedAppVersion();

    this._unsubscribes = [
      events.on(appUndoChannel, () => {
        getMainWindow()?.webContents.undo();
      }),
      events.on(appRedoChannel, () => {
        getMainWindow()?.webContents.redo();
      }),
      events.on(appPasteChannel, () => {
        getMainWindow()?.webContents.paste();
      }),
    ];
  }

  dispose(): void {
    for (const unsub of this._unsubscribes) unsub();
    this._unsubscribes = [];
  }

  getCachedAppVersion(): Promise<string> {
    if (this.cachedAppVersion) return Promise.resolve(this.cachedAppVersion);
    if (!this.cachedAppVersionPromise) {
      this.cachedAppVersionPromise = resolveAppVersion().then((version) => {
        this.cachedAppVersion = version;
        return version;
      });
    }
    return this.cachedAppVersionPromise;
  }

  async listInstalledFonts(
    refresh?: boolean
  ): Promise<{ fonts: string[]; cached: boolean; error?: string }> {
    const now = Date.now();
    if (
      !refresh &&
      this.cachedInstalledFonts &&
      now - this.cachedInstalledFonts.fetchedAt < FONT_CACHE_TTL_MS
    ) {
      return { fonts: this.cachedInstalledFonts.fonts, cached: true };
    }
    try {
      const fonts = await listInstalledFontsAll();
      this.cachedInstalledFonts = { fonts, fetchedAt: now };
      return { fonts, cached: false };
    } catch (error) {
      return {
        fonts: this.cachedInstalledFonts?.fonts ?? [],
        cached: Boolean(this.cachedInstalledFonts),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async openExternal(url: string): Promise<void> {
    if (!url || typeof url !== 'string') throw new Error('Invalid URL');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error('Invalid URL format');
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error(
        `Protocol "${parsedUrl.protocol}" is not allowed. Only http and https URLs are permitted.`
      );
    }
    await shell.openExternal(url);
  }

  async clipboardWriteText(text: string): Promise<void> {
    if (typeof text !== 'string') throw new Error('Invalid clipboard text');
    await clipboard.writeText(text);
  }

  async openSelectDirectoryDialog(args: {
    title: string;
    message: string;
  }): Promise<string | undefined> {
    const win = getMainWindow();
    log.info('openSelectDirectoryDialog: called', { hasWindow: !!win, title: args.title });
    const dialogOpts: Electron.OpenDialogOptions = {
      title: args.title,
      properties: ['openDirectory', 'dontAddToRecent'],
      defaultPath: app.getPath('home'),
    };
    try {
      const result = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      log.info('openSelectDirectoryDialog: result', {
        canceled: result.canceled,
        paths: result.filePaths,
      });
      if (result.canceled) return undefined;
      return result.filePaths[0];
    } catch (err) {
      log.error('openSelectDirectoryDialog: error', { error: String(err) });
      return undefined;
    }
  }
}

export const appService = new AppService();
