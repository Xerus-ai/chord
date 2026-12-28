import { shell, type BrowserWindow } from 'electron';
import { isAppUrl } from '@main/app/app-origin';
import { log } from '@main/lib/logger';

/**
 * Keeps a window that holds the preload bridge on the app's own document:
 * http(s) goes to the default browser, and any other URL opens nowhere.
 */
export function registerExternalLinkHandlers(win: BrowserWindow): void {
  const wc = win.webContents;

  const openOutside = (url: string) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
      return;
    }
    log.warn('Blocked the app window from opening', { url });
  };

  // window.open and target="_blank": the app has one window, and a second
  // would inherit this one's preload bridge.
  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openOutside(url);
  });
}
