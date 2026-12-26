#!/usr/bin/env bash
# Nightly dump of the chord database to R2 (devstation-mg6u.6), run as root by
# chord-backup.service (chord-backup.timer). Since ARCH-3a the Hocuspocus
# documents live in Postgres too (server/src/hocuspocus.ts), so the dump holds
# everything the server keeps except legacy files in shared/hocuspocus, which
# go beside it as a tarball (below).
#
#   DATABASE_URL     from /opt/chord/shared/.env (Neon's -pooler host becomes the
#                    direct one: pg_dump does not go through PgBouncer). Its password
#                    reaches pg_dump as PGPASSWORD, never in argv; a URL without
#                    user:password@ (a ?password= query, say) is refused, not dumped
#   R2_ACCOUNT_ID, R2_BACKUP_BUCKET, R2_BACKUP_KEY_ID, R2_BACKUP_SECRET
#                    from /etc/chord/backup.env (root 600; a key for that bucket only)
#
# A dump pg_restore cannot list, or an empty one, is never uploaded. The object
# is db/<UTC stamp>.dump (custom format), signed with curl's SigV4; the
# credentials go to curl on stdin, never in argv (/proc shows argv to every
# user). A signed HEAD must then report the dump's size. The bucket's lifecycle
# rule expires objects after 14 days. Restore: server/DEPLOYMENT.md.
#
# shared/hocuspocus can hold legacy .yjs documents a database server imports only
# when they are opened (server/src/hocuspocus.ts): when it holds any file it is
# uploaded beside the dump as db/<stamp>.hocuspocus.tar.gz.
#
# The test overrides paths and binaries: CHORD_ENV_FILE, CHORD_BACKUP_ENV,
# R2_ENDPOINT, BACKUP_PG_DUMP, BACKUP_PG_RESTORE, BACKUP_CURL, HOCUSPOCUS_DIR.
set -Eeuo pipefail
trap 'echo "backup-db: failed at line $LINENO" >&2' ERR

env_file=${CHORD_ENV_FILE:-/opt/chord/shared/.env}
backup_env=${CHORD_BACKUP_ENV:-/etc/chord/backup.env}
pg_dump=${BACKUP_PG_DUMP:-pg_dump}
pg_restore=${BACKUP_PG_RESTORE:-pg_restore}
curl=${BACKUP_CURL:-curl}
hocuspocus=${HOCUSPOCUS_DIR:-/opt/chord/shared/hocuspocus}

# The last NAME=value line of a dotenv file, surrounding quotes dropped.
read_var() {
  local value
  value=$(sed -n "s/^$1=//p" "$2" | tail -1 | tr -d '\r')
  value=${value#\"}; value=${value%\"}; value=${value#\'}; value=${value%\'}
  [ -n "$value" ] || { echo "backup-db: $1 is not set in $2" >&2; exit 2; }
  printf '%s' "$value"
}

for f in "$env_file" "$backup_env"; do
  [ -r "$f" ] || { echo "backup-db: cannot read $f" >&2; exit 2; }
done
database_url=$(read_var DATABASE_URL "$env_file")
direct_url=${database_url/-pooler./.}
# scheme://user:password@rest -> a password-free URL for argv, the password for PGPASSWORD
url_re='^([a-z]+://)([^:@/]+):([^@]*)@(.+)$'
if [[ $direct_url =~ $url_re ]]; then
  db_password=$(printf '%b' "${BASH_REMATCH[3]//%/\\x}")
  direct_url=${BASH_REMATCH[1]}${BASH_REMATCH[2]}@${BASH_REMATCH[4]}
else
  echo "backup-db: DATABASE_URL in $env_file is not scheme://user:password@host/db; refusing to put it in pg_dump's arguments" >&2
  exit 2
fi
account=$(read_var R2_ACCOUNT_ID "$backup_env")
bucket=$(read_var R2_BACKUP_BUCKET "$backup_env")
key_id=$(read_var R2_BACKUP_KEY_ID "$backup_env")
secret=$(read_var R2_BACKUP_SECRET "$backup_env")
endpoint=${R2_ENDPOINT:-https://$account.r2.cloudflarestorage.com}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dump=$work/db.dump
stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
object=db/$stamp.dump

PGPASSWORD=$db_password "$pg_dump" --format=custom --no-owner --no-privileges --dbname="$direct_url" --file="$dump"
size=$(stat -c %s "$dump")
[ "$size" -gt 0 ] || { echo "backup-db: pg_dump wrote an empty file" >&2; exit 1; }
"$pg_restore" --list "$dump" >/dev/null ||
  { echo "backup-db: pg_restore cannot read the dump; not uploaded" >&2; exit 1; }

# curl reads the credentials from its stdin config (-K -), so they are never in argv.
s3() {
  printf 'user = "%s:%s"\n' "$key_id" "$secret" |
    "$curl" -K - --fail --silent --show-error --aws-sigv4 'aws:amz:auto:s3' "$@"
}
# Uploads $1 as object $2, then fails unless the stored size is the file's.
put_checked() {
  local file=$1 name=$2 bytes stored
  bytes=$(stat -c %s "$file")
  s3 --upload-file "$file" "$endpoint/$bucket/$name" >/dev/null
  stored=$(s3 --head "$endpoint/$bucket/$name" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Ll]ength: *//p' | tail -1)
  [ "$stored" = "$bytes" ] ||
    { echo "backup-db: $name is stored as ${stored:-?} bytes, the file has $bytes: size mismatch" >&2; exit 1; }
  echo "backup-db: uploaded $name ($bytes bytes) to $bucket"
}
put_checked "$dump" "$object"
if [ -d "$hocuspocus" ] && [ -n "$(find "$hocuspocus" -type f -print -quit)" ]; then
  tar -czf "$work/hocuspocus.tar.gz" -C "$hocuspocus" .
  put_checked "$work/hocuspocus.tar.gz" "db/$stamp.hocuspocus.tar.gz"
fi
