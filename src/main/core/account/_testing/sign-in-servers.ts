import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * The two servers a sign-in talks to, as real HTTP on loopback: the sign-in server, whose address
 * a suite puts in `ACCOUNT_CONFIG.authServer.baseUrl`, and WorkOS, whose one address the SDK has
 * built in and `sendWorkosTo` replaces.
 *
 * Import it statically, so that it runs before the suite's `await import` of the account code:
 * the SDK keeps the `fetch` it finds when its client is made. It must not import anything that
 * reaches `electron`, which these suites replace.
 */
const WORKOS_URL = 'https://api.workos.com';

const servers: Server[] = [];
let workosUrl: string | null = null;

const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith(WORKOS_URL)) return realFetch(input, init);
  if (!workosUrl) throw new Error('the test reached for WorkOS without sendWorkosTo()');
  return realFetch(url.replace(WORKOS_URL, workosUrl), init);
};

/** Starts a server on a free port and returns its address. */
export async function startServer(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** An address nothing listens on: a port that was free a moment ago. */
export async function closedAddress(): Promise<string> {
  const url = await startServer(() => {});
  const server = servers.pop()!;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return url;
}

/** Answers every request with `body` as JSON. */
export function answerJson(body: unknown, status = 200): RequestListener {
  return (_req, res) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };
}

/** Sends what the WorkOS SDK asks to a local server, until `closeServers`. */
export function sendWorkosTo(url: string): void {
  workosUrl = url;
}

export async function closeServers(): Promise<void> {
  workosUrl = null;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
