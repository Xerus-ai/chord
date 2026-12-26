#!/usr/bin/env bash
# Nightly dump of the chord database to R2 (devstation-mg6u.6), run as root by
# chord-backup.service (chord-backup.timer). Since ARCH-3a the Hocuspocus
# documents live in Postgres too (server/src/hocuspocus.ts), so this one dump
# is the off-Neon copy of everything the server keeps.
#
#   DATABASE_URL     from /opt/chord/shared/.env (Neon's -pooler host becomes the
#                    direct one: pg_dump does not go through PgBouncer)
#   R2_ACCOUNT_ID, R2_BACKUP_BUCKET, R2_BACKUP_KEY_ID, R2_BACKUP_SECRET
#                    from /etc/chord/backup.env (root 600; a key for that bucket only)
#
# A dump pg_restore cannot list, or an empty one, is never uploaded. The object
# is db/<UTC stamp>.dump (custom format), signed with curl's SigV4; the
# credentials go to curl on stdin, never in argv (/proc shows argv to every
# user). A signed HEAD must then report the dump's size. The bucket's lifecycle
# rule expires objects after 14 days. Restore: server/DEPLOYMENT.md.
#
# The test overrides paths and binaries: CHORD_ENV_FILE, CHORD_BACKUP_ENV,
# R2_ENDPOINT, BACKUP_PG_DUMP, BACKUP_PG_RESTORE, BACKUP_CURL.
set -Eeuo pipefail
trap 'echo "backup-db: failed at line $LINENO" >&2' ERR

env_file=${CHORD_ENV_FILE:-/opt/chord/shared/.env}
backup_env=${CHORD_BACKUP_ENV:-/etc/chord/backup.env}
pg_dump=${BACKUP_PG_DUMP:-pg_dump}
pg_restore=${BACKUP_PG_RESTORE:-pg_restore}
curl=${BACKUP_CURL:-curl}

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
account=$(read_var R2_ACCOUNT_ID "$backup_env")
bucket=$(read_var R2_BACKUP_BUCKET "$backup_env")
key_id=$(read_var R2_BACKUP_KEY_ID "$backup_env")
secret=$(read_var R2_BACKUP_SECRET "$backup_env")
endpoint=${R2_ENDPOINT:-https://$account.r2.cloudflarestorage.com}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dump=$work/db.dump
object=db/$(date -u +%Y-%m-%dT%H%M%SZ).dump

"$pg_dump" --format=custom --no-owner --no-privileges --dbname="$direct_url" --file="$dump"
size=$(stat -c %s "$dump")
[ "$size" -gt 0 ] || { echo "backup-db: pg_dump wrote an empty file" >&2; exit 1; }
"$pg_restore" --list "$dump" >/dev/null ||
  { echo "backup-db: pg_restore cannot read the dump; not uploaded" >&2; exit 1; }

# curl reads the credentials from its stdin config (-K -), so they are never in argv.
s3() {
  printf 'user = "%s:%s"\n' "$key_id" "$secret" |
    "$curl" -K - --fail --silent --show-error --aws-sigv4 'aws:amz:auto:s3' "$@"
}
s3 --upload-file "$dump" "$endpoint/$bucket/$object" >/dev/null
stored=$(s3 --head "$endpoint/$bucket/$object" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Ll]ength: *//p' | tail -1)
[ "$stored" = "$size" ] ||
  { echo "backup-db: $object is stored as ${stored:-?} bytes, the dump has $size: size mismatch" >&2; exit 1; }
echo "backup-db: uploaded $object ($size bytes) to $bucket"
