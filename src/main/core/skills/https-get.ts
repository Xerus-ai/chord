import * as https from 'node:https';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** A URL's body as text; rejects on a network error and on anything but a 2xx answer. */
export function httpsGet(url: string, redirectCount = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    if (redirectCount >= MAX_REDIRECTS) {
      reject(new Error(`Too many redirects (>${MAX_REDIRECTS}) for ${url}`));
      return;
    }
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'chord-skills', Accept: 'application/vnd.github.v3+json' } },
      (res) => {
        const status = res.statusCode ?? 0;
        const { location } = res.headers;
        if (REDIRECT_STATUSES.has(status) && location) {
          res.resume();
          httpsGet(new URL(location, url).href, redirectCount + 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} for ${url}`));
          return;
        }
        // Decoded as a stream: a character can be split across two chunks.
        res.setEncoding('utf8');
        let data = '';
        res.on('data', (chunk: string) => (data += chunk));
        res.on('end', () => resolve(data));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => {
      req.destroy(new Error('Request timed out'));
    });
  });
}
