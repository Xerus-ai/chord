import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { z } from 'zod';
import { defineEvent } from '@shared/ipc/events';
import { createRPCController, registerRPCRouter } from '@shared/ipc/rpc';
import { events } from '@main/lib/events';
import { assertAppSender } from '../app-sender';
import { registerPrivilegedSchemes, setupAppProtocol } from '../protocol';
import { createMainWindow } from '../window';
import { runProbe } from './probe-report';

/** What one page got from main: the RPC's answer or refusal, and whether its event arrived. */
export interface SenderAnswer {
  invoked: string;
  handlerRan: boolean;
  eventArrived: boolean;
}

export interface SenderProbe {
  answers: Record<string, SenderAnswer>;
  /** The app page's call with a buffer and undefined optionals, and one with a wrong type. */
  attached: number | string;
  malformed: number | string;
}

registerPrivilegedSchemes();

runProbe(async () => {
  setupAppProtocol(join(app.getAppPath(), 'out/renderer'));
  const foreignPage = process.env.PROBE_FOREIGN_PAGE!;
  const appPage = 'app://chord/index.html';

  let handlerRuns = 0;
  const router = {
    probe: createRPCController(
      {
        read: () => `answer ${++handlerRuns}`,
        attach: (file: { data: ArrayBuffer; note?: string }, _tag?: string) => file.data.byteLength,
      },
      {
        read: z.tuple([]),
        attach: z.tuple([
          z.strictObject({ data: z.instanceof(ArrayBuffer), note: z.string().optional() }),
          z.string().optional(),
        ]),
      }
    ),
  };
  registerRPCRouter(router, ipcMain, assertAppSender);
  let eventsReceived = 0;
  events.on(defineEvent<string>('probe:event'), () => (eventsReceived += 1));

  async function ask(win: BrowserWindow): Promise<SenderAnswer> {
    const [runsBefore, eventsBefore] = [handlerRuns, eventsReceived];
    const invoked = (await win.webContents.executeJavaScript(
      `window.electronAPI.eventSend('probe:event', 'x');
       window.electronAPI.invoke('probe.read').then((a) => 'answered', (e) => 'refused: ' + e.message)`
    )) as string;
    return {
      invoked,
      handlerRan: handlerRuns > runsBefore,
      eventArrived: eventsReceived > eventsBefore,
    };
  }

  const main = createMainWindow();
  await main.loadURL(appPage);
  const other = new BrowserWindow({
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.mjs'), sandbox: false },
  });
  await other.loadURL(appPage);

  const answers: Record<string, SenderAnswer> = {
    app: await ask(main),
    otherWindow: await ask(other),
  };
  // Loaded from main, which no navigation guard stops.
  await main.loadURL(foreignPage);
  answers.foreignPage = await ask(main);
  await main.loadURL(appPage);
  answers.appAgain = await ask(main);
  const attach = (args: string) =>
    main.webContents.executeJavaScript(
      `window.electronAPI.invoke('probe.attach', ${args}).catch((e) => 'refused: ' + e.message)`
    ) as Promise<number | string>;
  return {
    answers,
    attached: await attach('{ data: new ArrayBuffer(7), note: undefined }, undefined'),
    malformed: await attach("{ data: 'seven bytes' }"),
  };
});
