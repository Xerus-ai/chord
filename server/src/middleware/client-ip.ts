import type { IncomingMessage } from 'node:http';

/**
 * How many reverse proxies stand between a client and this process, from
 * TRUST_PROXY; null when it is unset and callers connect directly. Only a hop
 * count is accepted: trusting every hop would take the client's address from
 * the part of X-Forwarded-For the client writes itself, and every IP-keyed
 * limit with it. Anything else stops the server at boot, because a value that
 * was silently ignored would leave those limits keyed on the proxy.
 */
export function readTrustedProxyHops(): number | null {
  const value = process.env.TRUST_PROXY;
  if (value === undefined) return null;
  if (!/^[1-9]\d?$/.test(value)) {
    throw new Error(
      `TRUST_PROXY must be the number of reverse proxies in front of this server (1 for the setup in DEPLOYMENT.md), got: '${value}'`
    );
  }
  return Number(value);
}

/**
 * The client's address for a socket upgrade, which Express never sees. Same
 * rule as Express's hop-count `trust proxy`: count back from the peer through
 * X-Forwarded-For, stopping at its first entry when it is shorter.
 */
export function clientIp(req: IncomingMessage, trustedHops: number | null): string {
  const peer = req.socket.remoteAddress ?? 'unknown';
  if (trustedHops === null) return peer;
  const forwarded = [req.headers['x-forwarded-for'] ?? []]
    .flat()
    .flatMap((value) => value.split(','))
    .map((address) => address.trim())
    .filter(Boolean);
  const nearestFirst = [peer, ...forwarded.reverse()];
  return nearestFirst[Math.min(trustedHops, nearestFirst.length - 1)]!;
}
