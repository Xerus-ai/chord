import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NavigationAnswer } from './_testing/navigation-probe';
import { runInElectron } from './_testing/run-in-electron';

/**
 * The main window holds the preload bridge, so it may show the app's own
 * document and nothing else. Real Electron, real window, real navigations: the
 * bug this catches is a page the app did not ship committing in that window, or
 * a second window opening with the same bridge.
 */
const APP_PAGE = 'app://chord/index.html';
const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<title>a dev server</title>');
});
let answers: Map<string, NavigationAnswer>;
let localhost: string;
let localFile: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  localhost = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  localFile = pathToFileURL(import.meta.filename).href;
  const targets = [
    localhost,
    localFile,
    'chord-artifact://page-1/index.html',
    `${APP_PAGE}?again`,
    // The app's origin is a prefix of this one.
    'app://chord.example/index.html',
  ];
  const got = await runInElectron<NavigationAnswer[]>('navigation-probe.ts', {
    PROBE_TARGETS: JSON.stringify(targets),
  });
  answers = new Map(got.map((answer) => [answer.target, answer]));
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('the main window', () => {
  it('stays on the app when its page heads for a local web server, which opens in the browser', () => {
    expect(answers.get(localhost)).toEqual({
      target: localhost,
      shows: APP_PAGE,
      windows: 1,
      browserFromNavigation: [localhost],
      browserFromWindowOpen: [localhost],
    });
  });

  it.each([
    ['a file on disk', () => localFile],
    ['an artifact page', () => 'chord-artifact://page-1/index.html'],
    ['another host of the app scheme', () => 'app://chord.example/index.html'],
  ])('stays on the app when its page heads for %s, which opens nowhere', (_what, target) => {
    expect(answers.get(target())).toEqual({
      target: target(),
      shows: APP_PAGE,
      windows: 1,
      browserFromNavigation: [],
      browserFromWindowOpen: [],
    });
  });

  it("follows a navigation within the app's own document, and opens no second window", () => {
    expect(answers.get(`${APP_PAGE}?again`)).toMatchObject({
      shows: `${APP_PAGE}?again`,
      windows: 1,
    });
  });
});
