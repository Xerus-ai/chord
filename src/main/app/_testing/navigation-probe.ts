import { join } from 'node:path';
import { app, BrowserWindow, protocol, shell } from 'electron';
import { APP_ORIGIN, registerPrivilegedSchemes, setupAppProtocol } from '../protocol';
import { createMainWindow } from '../window';
import { runProbe } from './probe-report';

/**
 * The real main window, asked by its own page to leave the app: each target is
 * navigated to in place, then opened as a new window. PROBE_TARGETS lists them.
 */
export interface NavigationAnswer {
  target: string;
  /** What the main window shows after the page set `location.href`. */
  shows: string;
  /** Windows open after `window.open`. */
  windows: number;
  /** What the default browser was handed, per attempt. */
  browserFromNavigation: string[];
  browserFromWindowOpen: string[];
}

registerPrivilegedSchemes();
app.on('window-all-closed', () => {});

/** Long enough for an allowed navigation to a local page to commit. */
const settle = () => new Promise((r) => setTimeout(r, 400));

runProbe(async () => {
  setupAppProtocol(join(app.getAppPath(), 'out/renderer'));
  protocol.handle(
    'chord-artifact',
    () => new Response('<title>artifact</title>', { headers: { 'content-type': 'text/html' } })
  );
  const handedToBrowser: string[] = [];
  shell.openExternal = async (url) => void handedToBrowser.push(url);

  const win = createMainWindow();
  const home = `${APP_ORIGIN}/index.html`;
  const answers: NavigationAnswer[] = [];
  for (const target of JSON.parse(process.env.PROBE_TARGETS!) as string[]) {
    await win.loadURL(home);
    await win.webContents.executeJavaScript(`void (location.href = ${JSON.stringify(target)})`);
    await settle();
    const shows = win.webContents.getURL();
    const browserFromNavigation = handedToBrowser.splice(0);

    await win.loadURL(home);
    await win.webContents.executeJavaScript(`void window.open(${JSON.stringify(target)})`, true);
    await settle();
    const windows = BrowserWindow.getAllWindows();
    for (const other of windows) if (other !== win) other.destroy();
    answers.push({
      target,
      shows,
      windows: windows.length,
      browserFromNavigation,
      browserFromWindowOpen: handedToBrowser.splice(0),
    });
  }
  return answers;
});
