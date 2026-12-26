import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/**
 * server/deploy/backup-db.sh (devstation-mg6u.6): the nightly dump of the chord database to R2.
 * The script runs under bash with the real curl against a local server that answers like R2's
 * S3 API (PUT, then HEAD). pg_dump and pg_restore are stood in through BACKUP_PG_DUMP and
 * BACKUP_PG_RESTORE (as deploy-migrate.test.ts stands in DEPLOY_PREPARE): a dev machine has no
 * Postgres client. The real dump and the restore drill run on chord-sync-1 (the receipt).
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', '..', 'server', 'deploy', 'backup-db.sh');
const KEY_ID = 'k1d0000000000000000000000000abcd';
const SECRET = 's3cr3t'.repeat(10) + 'ffff';
// A made-up password, built from parts so no key-shaped literal sits in the file.
const DB_PASSWORD = ['test', 'db', 'password', '42'].join('-');
const slash = (p: string) => p.replace(/\\/g, '/');

function bashPath(): string {
  if (process.platform !== 'win32') return 'bash';
  const git = execFileSync('where', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
  for (let dir = dirname(git); dir !== dirname(dir); dir = dirname(dir)) {
    const bash = join(dir, 'bin', 'bash.exe');
    if (existsSync(bash)) return bash;
  }
  throw new Error(`no Git Bash next to ${git}`);
}
const BASH = bashPath();

interface Seen {
  method: string;
  url: string;
  auth: string;
  body: Buffer;
}
let server: Server;
let endpoint: string;
let seen: Seen[] = [];
let headSize: (stored: number) => number = (n) => n;
const stored = new Map<string, Buffer>();

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts)));
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);
    seen.push({
      method: req.method ?? '',
      url: req.url ?? '',
      auth: String(req.headers.authorization ?? ''),
      body,
    });
    if (
      !String(req.headers.authorization ?? '').startsWith(`AWS4-HMAC-SHA256 Credential=${KEY_ID}/`)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'PUT') {
      stored.set(req.url ?? '', body);
      res.writeHead(200).end();
    } else if (req.method === 'HEAD' && stored.has(req.url ?? '')) {
      res
        .writeHead(200, { 'Content-Length': String(headSize(stored.get(req.url ?? '')!.length)) })
        .end();
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let dir: string;
afterEach(() => {
  seen = [];
  stored.clear();
  headSize = (n) => n;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A box-like layout: the server's .env, backup.env, the stand-ins, and the real curl behind a
 *  wrapper that logs its argv (BACKUP_CURL: Git Bash puts its own bin dirs ahead of any PATH). */
function box(dumpBody: string): {
  env: NodeJS.ProcessEnv;
  dumpArgs: string;
  dumpPassword: string;
  curlArgs: string;
  hocuspocus: string;
} {
  dir = mkdtempSync(join(tmpdir(), 'backup-db-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(dir, 'server.env'),
    `NODE_ENV=x\nDATABASE_URL="postgresql://chord:${DB_PASSWORD}@ep-damp-boat-b93joipl-pooler.c-7.eu-central-1.aws.neon.tech/devstation?sslmode=require"\n`
  );
  writeFileSync(
    join(dir, 'backup.env'),
    `R2_ACCOUNT_ID=acc1\nR2_BACKUP_BUCKET=chord-backups\nR2_BACKUP_KEY_ID=${KEY_ID}\nR2_BACKUP_SECRET=${SECRET}\n`
  );
  const dumpArgs = join(dir, 'pg_dump.args');
  const curlArgs = join(dir, 'curl.args');
  const dumpPassword = join(dir, 'pg_dump.password');
  const hocuspocus = join(dir, 'hocuspocus');
  mkdirSync(hocuspocus);
  const write = (name: string, text: string) => {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  };
  // pg_dump: records its argv and PGPASSWORD, and writes the body to --file=
  write(
    'pg_dump',
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >"${slash(dumpArgs)}"\n` +
      `printf '%s' "\${PGPASSWORD:-}" >"${slash(dumpPassword)}"\n` +
      `for a in "$@"; do case $a in --file=*) printf '%s' '${dumpBody}' >"\${a#--file=}";; esac; done\n`
  );
  // pg_restore --list: a custom-format dump starts with PGDMP
  write(
    'pg_restore',
    `#!/usr/bin/env bash\n[ "$1" = --list ] && [ "$(head -c 5 "$2")" = PGDMP ]\n`
  );
  const realCurl = execFileSync(BASH, ['-lc', 'command -v curl'], { encoding: 'utf8' }).trim();
  write(
    'curl',
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >>"${slash(curlArgs)}"\nexec "${realCurl}" "$@"\n`
  );
  const env = {
    ...process.env,
    CHORD_ENV_FILE: slash(join(dir, 'server.env')),
    CHORD_BACKUP_ENV: slash(join(dir, 'backup.env')),
    R2_ENDPOINT: endpoint,
    BACKUP_PG_DUMP: slash(join(bin, 'pg_dump')),
    BACKUP_PG_RESTORE: slash(join(bin, 'pg_restore')),
    BACKUP_CURL: slash(join(bin, 'curl')),
    HOCUSPOCUS_DIR: slash(hocuspocus),
  };
  return { env, dumpArgs, dumpPassword, curlArgs, hocuspocus };
}

function runScript(env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(BASH, [slash(SCRIPT)], { env, windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
}

describe('backup-db.sh (devstation-mg6u.6)', { timeout: 60_000 }, () => {
  it('uploads the dump under db/<UTC stamp>.dump, signed for the key id, body intact', async () => {
    // Bug caught: an unsigned or wrongly scoped upload (R2 answers 403), a key outside db/, or a
    // body changed on the way (a text-mode upload, a truncated file).
    const { env } = box('PGDMP-custom-format-bytes');
    const r = await runScript(env);
    expect(r.code, r.out).toBe(0);
    const put = seen.find((s) => s.method === 'PUT');
    expect(put?.url).toMatch(/^\/chord-backups\/db\/\d{4}-\d{2}-\d{2}T\d{6}Z\.dump$/);
    expect(put?.auth).toMatch(
      new RegExp(`^AWS4-HMAC-SHA256 Credential=${KEY_ID}/\\d{8}/auto/s3/aws4_request`)
    );
    expect(put?.body.toString()).toBe('PGDMP-custom-format-bytes');
    expect(seen.some((s) => s.method === 'HEAD' && s.url === put?.url)).toBe(true);
    expect(r.out).toMatch(/uploaded db\/.*\.dump \(25 bytes\)/);
    expect(r.out).not.toContain(SECRET);
  });

  it('never passes the key secret in a process argument', async () => {
    // Bug caught: --user id:secret on curl's command line, readable by every user in /proc.
    const { env, curlArgs } = box('PGDMP-x');
    expect((await runScript(env)).code).toBe(0);
    const args = readFileSync(curlArgs, 'utf8');
    expect(args).toContain('--aws-sigv4');
    expect(args).not.toContain(SECRET);
  });

  it('does not upload a dump pg_restore cannot list, and fails', async () => {
    // Bug caught: a failed or truncated pg_dump uploaded as the night's backup.
    const { env } = box('not a dump');
    const r = await runScript(env);
    expect(r.code).not.toBe(0);
    expect(seen.filter((s) => s.method === 'PUT')).toEqual([]);
  });

  it('fails when the stored size read back differs from the dump', async () => {
    // Bug caught: a partial upload counted as a backup.
    headSize = (n) => n - 1;
    const { env } = box('PGDMP-size-check');
    const r = await runScript(env);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/size/);
  });

  it("gives pg_dump the direct host, not Neon's pooler", async () => {
    // Bug caught: pg_dump through PgBouncer's transaction pooling (Neon advises the direct host).
    const { env, dumpArgs } = box('PGDMP-y');
    expect((await runScript(env)).code).toBe(0);
    const args = readFileSync(dumpArgs, 'utf8');
    expect(args).toContain('ep-damp-boat-b93joipl.c-7.eu-central-1.aws.neon.tech/devstation');
    expect(args).not.toContain('-pooler');
    expect(args).toContain('--format=custom');
  });

  it('gives pg_dump the database password through PGPASSWORD, never in its arguments', async () => {
    // Bug caught (review round 1, P1): the full DATABASE_URL in pg_dump's argv, so any user on the
    // box reads the production credential from /proc while the dump runs.
    const { env, dumpArgs, dumpPassword } = box('PGDMP-z');
    expect((await runScript(env)).code).toBe(0);
    expect(readFileSync(dumpArgs, 'utf8')).not.toContain(DB_PASSWORD);
    expect(readFileSync(dumpPassword, 'utf8')).toBe(DB_PASSWORD);
  });

  it('uploads a shared/hocuspocus folder holding files beside the dump; an empty one adds nothing', async () => {
    // Bug caught (review round 1, P2): legacy .yjs documents not yet imported into Postgres (they
    // are imported only when opened) left out of every backup.
    const empty = box('PGDMP-e');
    expect((await runScript(empty.env)).code).toBe(0);
    expect(seen.filter((s) => s.method === 'PUT').map((s) => s.url)).toEqual([
      expect.stringMatching(/\.dump$/),
    ]);
    seen = [];
    const full = box('PGDMP-f');
    writeFileSync(join(full.hocuspocus, 'doc-1.yjs'), 'legacy-yjs-bytes');
    const r = await runScript(full.env);
    expect(r.code, r.out).toBe(0);
    const puts = seen.filter((s) => s.method === 'PUT').map((s) => s.url);
    const stamp = puts[0].match(/db\/(.*)\.dump$/)?.[1];
    expect(puts).toEqual([
      `/chord-backups/db/${stamp}.dump`,
      `/chord-backups/db/${stamp}.hocuspocus.tar.gz`,
    ]);
    const tar = seen.find((s) => s.url.endsWith('.tar.gz'))!.body;
    expect(tar.subarray(0, 2).toString('hex')).toBe('1f8b');
  });
});
