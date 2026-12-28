import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { isAppUrl } from './app-origin';
import { getMainWindow } from './window';

/**
 * Throws unless an IPC message comes from the app's own document in the main
 * window. The preload bridge reaches every procedure, and Electron delivers a
 * message from whatever document holds it.
 */
export function assertAppSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  const frame = event.senderFrame;
  const win = getMainWindow();
  if (win && event.sender === win.webContents && frame && !frame.parent && isAppUrl(frame.url)) {
    return;
  }
  throw new Error(`Refused IPC from ${frame?.url ?? 'a frame that is gone'}: not the app window`);
}
