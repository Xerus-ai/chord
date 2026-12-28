import { ipcMain } from 'electron';
import { createEventEmitter, type EmitterAdapter } from '@shared/ipc/events';
import { assertAppSender } from '@main/app/app-sender';
import { getMainWindow } from '@main/app/window';
import { log } from '@main/lib/logger';

function createMainAdapter(): EmitterAdapter {
  return {
    emit: (eventName: string, data: unknown, topic?: string) => {
      const channel = topic ? `${eventName}.${topic}` : eventName;
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send(channel, data);
      }
    },
    on: (eventName: string, cb: (data: unknown) => void, topic?: string) => {
      const channel = topic ? `${eventName}.${topic}` : eventName;
      const handler = (event: Electron.IpcMainEvent, data: unknown) => {
        try {
          assertAppSender(event);
        } catch (error) {
          // The sender awaits no answer, and a throw here would be main's uncaught exception.
          log.error('Dropped an event', { channel, error: String(error) });
          return;
        }
        cb(data);
      };
      ipcMain.on(channel, handler);
      return () => ipcMain.removeListener(channel, handler);
    },
  };
}

export const events = createEventEmitter(createMainAdapter());
