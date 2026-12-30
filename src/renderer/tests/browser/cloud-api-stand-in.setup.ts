import { createServer, type IncomingMessage, type Server } from 'node:http';

/**
 * A local stand-in for the sync server's REST API, for the browser project
 * (vitest globalSetup, run in Node). The browser project builds the renderer
 * with VITE_CLOUD_API_URL pointing here (vitest.config.ts), so no browser test
 * reaches a real server. It answers CORS preflights as the real server's cors
 * middleware does (the requesting origin and requested headers reflected), so
 * a header the real server would refuse to accept cross-origin fails here too.
 * GET /__seen lists each request it served, with the X-Chord-Version it carried,
 * and each socket upgrade, with the chord_version its URL named.
 * PUT /__answers sets what a path answers with, as { "<METHOD> <path>": body };
 * every other path answers {}. Test files run at once against this one server:
 * a file that sends its own bearer token here is answered apart from the others.
 */
export const BROWSER_TEST_CLOUD_API_PORT = 63410;

type Seen = { method: string; path: string; version: string | null };

let server: Server | null = null;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function setup(): Promise<void> {
  const seen: Seen[] = [];
  const answers = new Map<string, unknown>();
  server = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      const requested = req.headers['access-control-request-headers'];
      if (requested) res.setHeader('Access-Control-Allow-Headers', requested);
      res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE');
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.url === '/__seen') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(seen));
      return;
    }
    if (req.url === '/__answers') {
      const caller = req.headers.authorization ?? '';
      void readJson(req).then((body) => {
        for (const [route, answer] of Object.entries(body as object)) {
          answers.set(`${caller} ${route}`, answer);
        }
        res.statusCode = 204;
        res.end();
      });
      return;
    }
    const header = req.headers['x-chord-version'];
    seen.push({
      method: req.method ?? '',
      path: req.url ?? '',
      version: (Array.isArray(header) ? header[0] : header) ?? null,
    });
    res.setHeader('Content-Type', 'application/json');
    const route = `${req.method} ${req.url}`;
    const own = answers.get(`${req.headers.authorization} ${route}`);
    res.end(JSON.stringify(own ?? answers.get(` ${route}`) ?? {}));
  });
  // A socket's upgrade is recorded with the version its URL names, then dropped:
  // the tests read what the client asked for, not a live socket.
  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url ?? '/', 'http://stand-in');
    seen.push({
      method: 'UPGRADE',
      path: url.pathname,
      version: url.searchParams.get('chord_version'),
    });
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject);
    server!.listen(BROWSER_TEST_CLOUD_API_PORT, '127.0.0.1', resolve);
  });
}

export async function teardown(): Promise<void> {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
}
