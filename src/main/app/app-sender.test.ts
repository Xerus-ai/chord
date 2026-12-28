import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInElectron } from './_testing/run-in-electron';
import type { SenderProbe } from './_testing/sender-probe';

/**
 * Main answers the app's own document in the main window and no other page,
 * even one that reached the preload bridge. Real Electron, real IPC: the bug
 * this catches is a handler or an event listener running for a foreign page.
 */
const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<title>foreign</title>');
});
let probe: SenderProbe;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  probe = await runInElectron('sender-probe.ts', {
    PROBE_FOREIGN_PAGE: `http://127.0.0.1:${port}/`,
  });
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const SERVED = { invoked: 'answered', handlerRan: true, eventArrived: true };
const REFUSED = {
  invoked: expect.stringContaining('refused') as string,
  handlerRan: false,
  eventArrived: false,
};

describe('who main answers', () => {
  it('serves the app in the main window, also after a reload', () => {
    expect(probe.answers.app).toEqual(SERVED);
    expect(probe.answers.appAgain).toEqual(SERVED);
  });

  it('refuses a page from another origin in the main window', () => {
    expect(probe.answers.foreignPage).toEqual(REFUSED);
  });

  it('refuses any other window', () => {
    expect(probe.answers.otherWindow).toEqual(REFUSED);
  });

  it('gives a handler the arguments its schema names, as they cross IPC, and refuses others', () => {
    expect(probe.attached).toBe(7);
    expect(probe.malformed).toContain('argument 0.data');
  });
});
