# Deploying the Chord Sync Server

A runbook for standing up the Chord cloud sync server for your own small team
(5-10 users). One VPS, no Kubernetes, no horizontal scaling — that's a later
problem. Follow this top to bottom.

**Chord's own box runs this runbook as scripts, in `server/deploy/`:**

- `bootstrap.sh` (root, once, safe to rerun) installs Caddy, Node at `.nvmrc`'s
  version, the `chord` and `deploy` users, `/opt/chord/{releases,shared,bin}`,
  the `chord-sync` unit (`chord-sync.service`), the `Caddyfile` and the
  sudoers line. Its last line counts what it changed.
- `deploy.sh <tag> <sha>` is the deploy key's forced command. It takes a
  `git archive` of the tag on stdin, then installs, builds, migrates, flips
  `/opt/chord/current` and checks that `/health` reports the tag. If the
  release is unhealthy, it flips back. It keeps the newest 3 releases. In use:
  `git archive --format=tar <tag> | ssh deploy@<host> deploy <tag> <sha>`.
- `box-check.sh` is the live check: health over https, the two services, a
  bootstrap rerun that changes nothing, and the deploy key refused a shell.
- `/opt/chord/shared/.env` holds the section 3 values. Leave out `PORT`,
  `HOCUSPOCUS_PORT` and `NODE_ENV`: the unit sets them, because Caddy owns
  port 1235 and Hocuspocus listens behind it on 1236. It also needs
  `MIGRATE_DATABASE_URL`, the direct (unpooled) connection string: Neon's host
  without `-pooler`. The migrate lock is a session advisory lock, and those
  do not hold through the pooler.
- The deploy key can't open a shell, but it can ship code: the build runs as
  `deploy`, and the server runs as `chord` with the production `.env`. Guard
  it like a production credential.
- Besides `deploy <tag> <sha>`, the key answers two read-only requests:
  `version` (the sha256 of the installed `deploy.sh`) and `status` (disk use
  and the newest `schema_ahead` line of `deploy.log`), which the harness's
  release-health check reads. The box only installs a changed `deploy.sh` when
  `bootstrap.sh` runs again; until then `status` is refused.
- **Rolling back by hand.** `deploy.sh` can't do this: `migrate --status`
  refuses a release that is older than the database. As root:

  ```bash
  ls -t /opt/chord/releases                      # the newest 3; pick <prev>
  ln -sfn /opt/chord/releases/<prev> /opt/chord/current.tmp && mv -T /opt/chord/current.tmp /opt/chord/current
  printf 'CHORD_RELEASE_TAG=%s\nCHORD_RELEASE_COMMIT=%s\n' <prev> <its sha> > /opt/chord/shared/release.env
  systemctl restart chord-sync && curl -s 127.0.0.1:1234/health   # names <prev>
  ```

  Only migrations written expand/contract leave the database usable by
  `<prev>` (see the lint below).
- `/health` returns `version` (the deployed tag; `null` outside a deploy),
  `commit` and `epoch`.
- Release preflight runs `pnpm run lint:migrations`. A migration that drops,
  renames or retypes a column, or adds a `NOT NULL` column without a
  `DEFAULT`, needs a `-- contract-for: vX.Y.Z` header naming a released tag
  (expand/contract).

## 1. What you're deploying

One Node process (`server/src/index.ts`) that serves REST + WebSocket on
`PORT` (work items, chat, presence, sharing, git-state) and a Hocuspocus/Yjs
server on `HOCUSPOCUS_PORT` (live artifact co-editing), both against one
Neon Postgres database. WorkOS handles authentication. The Electron client
connects to both ports directly — there's no API gateway or BFF layer.

## 2. Prerequisites

- **Node 24.14.0** — pinned in the repo root's `.nvmrc`; `package.json`
  requires `>=24.0.0`. Use `nvm use` from the repo root, or install that
  version directly.
- **pnpm >= 10.28.0** (`pnpm-workspace.yaml` makes `server/` a workspace
  member of this repo, not an independent package — you check out the whole
  repo, not just `server/`). The server also depends on the workspace package
  `@chord/protocol` (the shared cloud wire contract), which resolves through
  the repo-root `node_modules`; `pnpm run build` below compiles it first, so
  there is no extra step, but the whole repo must stay on disk at runtime.
- **A Neon Postgres project.** Copy its pooled connection string for
  `DATABASE_URL` below.
- **A WorkOS project**, AuthKit enabled. From the WorkOS dashboard, copy:
  - API Key → `WORKOS_API_KEY`
  - Client ID → `WORKOS_CLIENT_ID`
  - Add `https://<your-domain>/auth/callback` as a Redirect URI.
- **A VPS with a domain pointed at it** (an A record is enough; the reverse
  proxy in step 6 gets you TLS).

## 3. Environment

Copy `server/.env.example` to `server/.env` and fill in, var by var:

| Var | Notes |
|---|---|
| `DATABASE_URL` | Neon pooled connection string. |
| `WORKOS_API_KEY`, `WORKOS_CLIENT_ID` | From step 2. |
| `PORT` | REST + WS port. Defaults to `1234`. |
| `HOCUSPOCUS_PORT` | Yjs port. Defaults to `1235`. |
| `NODE_ENV` | **Must be `production`.** If `WORKOS_CLIENT_ID` is also missing, the server refuses to start rather than silently disabling auth (`middleware/auth.ts`) — this is intentional, not a bug to work around. |
| `DEV_MODE` | Leave unset. It only takes effect when `NODE_ENV` is NOT `production`, so it's inert here regardless — never set it on a production box. |
| `ALLOWED_ORIGINS` | Leave unset unless you're also running a non-default renderer build (the packaged Electron app's `app://` origin is always allowed). |
| `TRUST_PROXY` | **Set to `1`** — you're terminating TLS at a reverse proxy in step 6, one hop in front of this process. Without it, the IP-keyed rate limiters (auth endpoints) see every caller as the proxy's own address, and legitimate concurrent sign-ins throttle each other; the collab port's limit on sockets waiting to join a document (50 per address, `src/collab-gate.ts`) is then shared by every client too, so a few of them can keep everyone out of live editing. The server refuses to start on anything but a hop count, `true` included. Never set it above the real number of proxies, and keep `PORT` and `HOCUSPOCUS_PORT` reachable only through the proxy (`bootstrap.sh`'s firewall does this): a caller that skips the proxy writes its own `X-Forwarded-For`. |
| `SYNC_SERVER_URL` | `https://<your-domain>` — **required.** The public origin of this server: public artifact links (`/p/<token>`) and their OpenGraph `og:url` are built from it. The server refuses to start without it. |
| `SHARE_LINK_SECRET` | **Required.** 32+ random bytes (`openssl rand -base64 48`). Public artifact link tokens are HMACs of the link id under this secret; the database stores only their hashes. Rotating it invalidates every public link. The server refuses to start without it. |
| `POLAR_ACCESS_TOKEN` | Only with billing on. The token needs the `subscriptions:read` scope: each subscription webhook reads the org's subscriptions from Polar and is answered 5xx when it cannot. Before deploying a new token or the first release that reads them, check it: `curl -fsS -H "Authorization: Bearer $POLAR_ACCESS_TOKEN" 'https://api.polar.sh/v1/subscriptions/?limit=1'` must succeed. |
| `CHORD_FEATURE_FLAGS` | Optional. Comma-separated feature flags to turn on for every desktop, from the registry in `packages/protocol/src/feature-flags.ts` (e.g. `whats_new`); `/health` serves them as `flags`. Unset turns none on. A name not in the registry stops the server at boot, naming it. To flip one on the box: edit `/opt/chord/shared/.env`, restart the unit, check `/health`. Apps read it at the next check (within 30 min; at once on launch). A restart drops every open socket for a moment (clients reconnect). A typo in a hand flip stops the server at boot and the unit restarts in a loop (no flip-back, unlike a deploy): `journalctl -u chord-sync -n 20` names the flag; fix `.env` and restart. **Removing a flag:** take its name out of `.env` (and restart) *before* deploying the release whose registry drops it; otherwise that release refuses to boot and `deploy.sh` flips back to the previous one. |

You'll also configure the **Electron client's** build-time env to point at
this deployment — not covered here (client repo root `.env.example`), but
note now for step 6: `VITE_CLOUD_API_URL`/`VITE_CLOUD_WS_URL` point at
`PORT` through the proxy, `VITE_COLLAB_WS_URL` points at `HOCUSPOCUS_PORT`
through the proxy on a **different port**, not a path.

## 4. Database migrations — read this section carefully

`server/src/db/migrations/` is the deployable migration set: **hand-written
SQL, applied in numeric order by `pnpm run migrate`.** `server/drizzle/` is a *different*
thing — `drizzle-kit`'s own snapshot chain, generated so future
`drizzle-kit generate` runs have a consistent history. **Never apply
anything from `server/drizzle/` directly; nothing in this repo's deploy
path reads it.**

Apply them with the runner, from `server/`:

```bash
pnpm run migrate --status    # report applied/pending, write nothing
CHORD_RELEASE_TAG=<tag> pnpm run migrate   # what deploy.sh runs: apply every file this database is missing
pnpm run migrate --unreleased              # the same, on a disposable or local database only
```

**One runner at a time.** migrate takes a database-wide advisory lock. A second
runner waits up to `CHORD_MIGRATE_LOCK_WAIT_S` seconds (default 120), then
refuses naming the session that holds it; each wait for a table lock inside a
migration gives up after 30 s and rolls that file back.

**A write needs a release.** Dev and prod share one database, so a plain
`pnpm run migrate` refuses to apply (or `--baseline`) unless `CHORD_RELEASE_TAG`
is set, which deploy.sh does with the tag it deploys, or `--unreleased` is
passed. Without the guard a feature branch's unreleased file would reach
production past the release's migration lint, and every later deploy would
refuse the database (ahead of the code, or a checksum mismatch once the file
changes before it ships). Never pass `--unreleased` against the shared
database.

`src/db/migrate.ts` reads the directory in numeric order, applies each
pending file **in its own transaction**, and records it in a `_migrations`
ledger table (file name + SHA-256 of the file). "Which files does this
database already have?" is therefore answered by the database, not by
whoever last ran the deploy — which is the whole point, because getting that
answer wrong by hand is how a database ends up mid-set.

It connects over the WebSocket driver (`Client`), not the app's `neon()`
HTTP driver: over HTTP every statement is its own implicit transaction, so a
file that fails halfway would leave its earlier statements committed. Under
the runner a failed file is rolled back whole and the run stops there,
leaving the ledger accurate.

It refuses to apply anything at all — rather than guessing — when:

- a file that the ledger says was applied has since **changed** (migrations
  are immutable; write a new one),
- the ledger names a migration that **isn't in this checkout** (the database
  is ahead of the code you're deploying),
- a **pending file is numbered below** an applied one (it would run against a
  schema that has already moved past it),
- any `.sql` file in the directory is **misnamed** or **duplicates a number**
  (it would be silently skipped, or its order would be ambiguous),
- the database already has application tables but **no ledger** — see
  "Adopting an existing database" below.

**A fresh database starts at `0000_baseline.sql`** — it creates the 18 tables
that predate this directory (`users`, `work_items`, `chat_messages`, and the
rest), which were originally created by a `drizzle-kit push` against a live
database and therefore existed in no file on the deploy path at all.
Standing up a new Neon project without it gives you a server that fails on
its first query, because 0001-0010 only ALTER and reference those tables.
On a fresh database `pnpm run migrate` starts there on its own.

Read each file's own header comment before applying — several document a
pre-check query or a data-repair step that runs as part of the migration,
not just a schema change.

### Adopting an existing database

A database migrated by hand before the runner existed has the full schema
and an empty ledger. The runner detects exactly that (tables present, ledger
empty) and **stops**, because blindly re-applying 0000 onward to it would
fail on the first unguarded statement — and 0003 carries a data migration
that renumbers artifact versions.

Tell it what that database already received, once. This is a one-time
operator step on the shared database, so it carries the tag of the release
being deployed, exactly as deploy.sh would; on any other database use
`--unreleased` instead of the tag:

```bash
CHORD_RELEASE_TAG=<tag> pnpm run migrate --baseline 0010   # record 0000..0010 as applied, run none of them
CHORD_RELEASE_TAG=<tag> pnpm run migrate                   # then apply anything newer, normally
```

`--baseline` only writes ledger rows; it executes no SQL from the migrations.
Name the **last** migration the database actually got — if you name one it
never received, that file is now recorded as applied and will never run.

### What keeps this set honest

`agent_plan_requests` reached production missing not because a file was
skipped, but because **no migration for it was ever written**: the `pgTable`
was added to `src/db/schema.ts`, every route querying it typechecked and
passed review, and nothing compared the schema against this directory. The
table simply did not exist on any deployed database until 0008 was written.

`src/db/migration-coverage.test.ts` now enforces the invariant that would
have caught it: every `pgTable` in `src/db/schema.ts` must have a
`CREATE TABLE` in some file here, and the numeric prefixes must be unique and
contiguous with no gaps. It runs as part of `pnpm run test` at the repo root
and carries no exception list. If you add a table to the schema and no
migration, the suite fails by name before the change can merge.

The guard is **column-level too**. `src/db/migration-schema.ts` replays this
directory's DDL — `CREATE TABLE`, `ADD COLUMN`, `DROP COLUMN`,
`RENAME COLUMN`, including statements inside a `DO $$ ... $$` guard block —
and reconstructs the shape a database ends up in; the test then compares that
against every column in `schema.ts` and names any that no file here creates.
That closes the gap `share_tokens.invited_email` shipped through (the column
was in `schema.ts` and in `server/drizzle/`, no file here created it, and
sign-in broke on every database built from this runbook — 0009 is the fix).
A schema change that never reaches this directory now fails the suite by
`table.column` name instead of needing a by-hand check.

### If sign-in fails with `column "invited_email" does not exist`

You are missing **0009**. Apply it and the error clears:

```
ERROR: column "invited_email" does not exist
```

The column lives in `src/db/schema.ts` and in `server/drizzle/`, but until
0009 no file in *this* directory created it — so every database built from
this runbook lacked it. The failing query is in `sync-profile`
(`src/server.ts`), which runs on **sign-in for every user who has an email**,
so the symptom is total sign-in failure rather than a broken corner of
sharing. Share-by-email to an invitee without an account
(`src/routes/sharing.ts`) fails for the same reason.

0009 is guarded with `IF NOT EXISTS` on both statements, so it is safe to
apply blind: if an environment already got the column from a `drizzle-kit
push`, the file is a no-op there and the loop continues.

## 5. Build & run

From the **repo root** (not `server/` — this is a pnpm workspace, the
lockfile lives at the root):

```bash
pnpm install --ignore-scripts
```

`--ignore-scripts` is required here, not optional: the root `postinstall`
runs an Electron native-module rebuild (`scripts/postinstall.ts`) that has
nothing to do with the server and can fail outright on a machine without
the Electron build toolchain — verified this exact failure mode while
adding a server dependency earlier (an `EPERM` from `electron-rebuild`
trying to touch a locked `.node` file). The server has no native
dependencies of its own; skipping install scripts doesn't cost it anything.

Then build and run:

```bash
cd server
pnpm run build   # tsc -> server/dist/
pnpm run start   # node dist/index.js — reads server/.env via dotenv
```

Confirm it's alive (separate shell): `curl http://localhost:$PORT/health`
should return `{"status":"ok",...}`.

For a real deploy, keep it running with a minimal systemd unit — one
process covers both `PORT` and `HOCUSPOCUS_PORT` (`index.ts` starts both):

```ini
# /etc/systemd/system/chord-sync.service
[Unit]
Description=Chord sync server
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/chord/server
EnvironmentFile=/opt/chord/server/.env
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now chord-sync
```

## 6. Reverse proxy

The client connects to **two separate ports on the same domain** — not a
path split, not subdomains. Confirmed by reading the client's own config:
`VITE_CLOUD_WS_URL=wss://<domain>/ws` (path-routed, `PORT`) but
`VITE_COLLAB_WS_URL=wss://<domain>:1235` (`HocuspocusProvider` connects to
this URL directly — `src/renderer/features/artifacts/collaboration-provider.tsx`).
So the proxy needs a listener on 443 *and* one on the Hocuspocus port.

Caddy handles this in one file, including automatic HTTPS on both listeners
(Caddyfile, adjust the domain and ports to match your `.env`):

```
<your-domain>:443 {
  reverse_proxy localhost:1234
}

<your-domain>:1235 {
  reverse_proxy localhost:1235
}
```

Caddy's `reverse_proxy` upgrades WebSocket connections automatically — no
extra directive needed for `/ws` or the Hocuspocus root. If you'd rather use
nginx, you need explicit `Upgrade`/`Connection` header passthrough on both
server blocks; Caddy's default behavior is simpler to get right, which is
why it's the recommendation here for a first deploy.

## 7. Deploy-order rule: server before client

If you ever rebuild the Electron client with a change to git-state pushes
(the delta/`content_hash` protocol — `server/src/routes/git-state.ts`,
`src/main/core/work-items/git-state-capture.ts`), **deploy the updated
server before that client build reaches any user.** An old server doesn't
error on the new field — it silently ignores `content_hash` and applies its
old full-replace logic, which can drop content the new client assumed was
already stored. Raising the minimum desktop version (below) is the one other
ordering constraint, in the opposite direction; everything else degrades
gracefully in either direction.

### Raising the minimum desktop version: client before server

`MIN_DESKTOP_VERSION` (`packages/protocol/src/version.ts`) is what `/health`
advertises, and an app below it shows only the update screen until it updates.
Raise it in a server deploy **only after** a desktop release that meets it is
published and reachable on every channel, or users are told to update to
something that does not exist yet:

1. Publish a release that meets the new minimum on **both** channels. Each
   channel's apps read only their own manifests (`v1-stable*`, `v1-canary*`),
   so a stable release leaves every older canary install with nothing to
   update to. The upload puts installers on R2 first, then the manifests.
2. Probe both tags, the stable `vX.Y.Z` and the canary that meets the minimum:
   `node scripts/release/probe.ts --tag <tag> --out <receipt>` must pass. It
   checks that each platform's manifest (Windows, mac, linux) names exactly
   that tag's version and that every file it names answers 200 with a matching
   sha512. Probe the releases that are current when you raise the minimum: once
   a newer release replaces a manifest, an older tag's probe fails.
3. Check that the download page the update screen links to
   (`CHORD_RELEASES_URL`) serves that release: the probe covers only R2.
4. Only then merge the change that raises `MIN_DESKTOP_VERSION` and deploy that
   server release.

Set the minimum to the first compatible build. When canaries of X.Y.Z carry
the compatible client, write `X.Y.Z-canary.K` for the first such canary
(`X.Y.Z-canary.N` sorts below `X.Y.Z`); `X.Y.Z-0` would also admit canaries cut
before the change.

Lowering it, or rolling the server back to a lower minimum, locks no one out:
an app it blocked passes on its next version check (every 30 minutes) or on
restart. It is data-safe only if the running server still accepts those older
clients; a minimum is usually raised because it no longer does.

## 8. Upgrades & restarts

Restarting the server process drops every open WebSocket connection.
Clients auto-reconnect and reseed their view on reconnect — this is
automatic (`SERVER_EPOCH`, a fresh random value per process, lets a
reconnecting client tell "the server restarted" apart from "I have a real
gap in this connection's event stream," and both cases already trigger a
resync). No manual client action needed after a restart.

For future schema changes: the migrations ship in a release, and deploy.sh
applies them (step 4, with the release's `CHORD_RELEASE_TAG`) **before** it
switches to the code that depends on them, never the other way around. It is a
no-op when the database is already current.

## 9. Verify it works

1. `curl https://<your-domain>/health` → `{"status":"ok",...}`.
2. Sign in from the Electron app pointed at this server (`CHORD_AUTH_SERVER_URL`
   / `VITE_CLOUD_API_URL` set to `https://<your-domain>` in the client build).
3. Share a work item between two accounts and confirm both see live
   updates (presence, chat) — or use this repo's `chord-multiplayer-test`
   skill if you have two test accounts handy.

## 10. Limits to know about

- **Rate limits** (`server/src/middleware/rate-limit.ts`): 300 req/min per
  user generally; 30/min per IP on `/auth/callback`; 60/min per IP on
  `/auth/poll` (sized for its real ~1.5s polling cadence during sign-in);
  30/min per user on `/auth/sync-profile`. WebSocket: 60 messages and 1MB
  per connection per second, connection closed after 3 consecutive
  over-budget seconds.
- **Single process, vertical scaling only.** `ConnectionManager` (rooms,
  presence) lives in one process's memory — there's no Redis fan-out yet,
  so don't run two instances behind a load balancer expecting them to share
  state. Fine for 5-10 users on one box; revisit if that changes.
- **Legacy on-disk Hocuspocus data** (`server/data/hocuspocus/*.yjs`, from
  before migration 0006): the server lazy-imports any such file into
  Postgres the first time that document loads after this deploy, then reads
  from Postgres from then on (`server/src/hocuspocus.ts`). If you're
  migrating an *existing* instance, copy that folder over before first
  boot. A fresh install has no such folder and doesn't need one.

## 11. Backups

Everything the server keeps is in Postgres, Hocuspocus documents included
(since migration 0006, `server/src/hocuspocus.ts`), except legacy `.yjs`
documents and version snapshots in `/opt/chord/shared/hocuspocus` from before it:
a database server imports each one only when it is first opened. On
chord-sync-1 that folder was empty on 2026-12-26; whenever it holds a file the
nightly run uploads it too. Two copies exist (devstation-mg6u.6):

- **Neon's restore window**: 7 days of history on the `chord` project
  (`history_retention_seconds` 604800). A bad migration or a bad write: restore
  or branch from a time inside the window.
- **A nightly dump off Neon**: `chord-backup.timer` (02:30 UTC, up to 15 min
  later) runs `/opt/chord/bin/backup-db.sh` as root: `pg_dump --format=custom`
  of `DATABASE_URL` (direct host, not the pooler), checked with
  `pg_restore --list`, uploaded to the private R2 bucket `chord-backups` as
  `db/<UTC stamp>.dump` (with `db/<UTC stamp>.hocuspocus.tar.gz` when that folder
  holds files), each size read back. The database password reaches pg_dump as
  `PGPASSWORD`, never on its command line. The bucket expires objects
  after 14 days. Check the last run: `systemctl status chord-backup.service`,
  `journalctl -u chord-backup.service -n 20`.

**The key file.** `/etc/chord/backup.env` (root:root 600) holds
`R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_BACKUP_KEY_ID`, `R2_BACKUP_SECRET`: an
R2 key limited to object read/write on `chord-backups`. The operator copies it
from their machine without printing it, for example
`scp ~/.chord-backup.env root@<host>:/etc/chord/backup.env`, then re-runs
bootstrap.sh (which sets its mode). bootstrap.sh says when it is missing.

**Restore drill** (run after any change to the backup, and before trusting it):

1. Download the newest `db/*.dump` with the same key (any S3 client, endpoint
   `https://<account>.r2.cloudflarestorage.com`).
2. Create a throwaway Neon branch with an empty database and restore into it:
   `pg_restore --no-owner --no-privileges --dbname=<branch direct URL> <file>`.
3. Compare `select count(*)` of every table in `public` between the branch and
   production; they match up to writes made since the dump.
4. Delete the branch.
5. If the same night has a `db/<UTC stamp>.hocuspocus.tar.gz`, check it lists
   with `tar -tzf <file>`. To restore it for real (after a lost or rebuilt box),
   stop `chord-sync`, extract it into the legacy folder and give it back to
   the service user:
   `tar -xzf <file> -C /opt/chord/shared/hocuspocus && chown -R chord:chord /opt/chord/shared/hocuspocus`,
   then start `chord-sync`. Each document is imported into Postgres when it is
   next opened.

The last drill's result is in `.command-center/proofs/devstation-mg6u.6/`
(harness repo).
