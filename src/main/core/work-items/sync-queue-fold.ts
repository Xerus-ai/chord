import { and, asc, count, eq, gt, inArray, sql } from 'drizzle-orm';
import type { db } from '@main/db/client';
import { syncQueue, type SyncQueueRow } from '@main/db/schema-sync';
import {
  ATTEMPTED_NO_BACKOFF,
  mergeQueuePayloads,
  type SyncEntityType,
  type SyncPayloadByEntity,
} from './sync-queue-entities';

/**
 * No undelivered change is sent over a newer one (devstation-zb8y.14). A row in
 * flight cannot take a newer edit in, so that edit gets a row of its own; the
 * first may come back undelivered, back off and be sent last. So whenever an
 * item's rows are written, those at rest are folded: an older one never keeps a
 * value that a newer one sets.
 */

type Tx = Pick<typeof db, 'select' | 'update' | 'delete'>;
type Payload = SyncPayloadByEntity[SyncEntityType];

/** Creates and updates not in flight. A payload that cannot be read is left out: its own send fails it. */
const FOLDABLE = and(
  inArray(syncQueue.operation, ['create', 'update']),
  inArray(syncQueue.status, ['pending', 'failed']),
  sql`json_valid(${syncQueue.payload})`
);

const isPending = (row: SyncQueueRow) => row.status === 'pending';
const payloadOf = (row: SyncQueueRow) => JSON.parse(row.payload) as Payload;

/** Folds the rows of one item that are not in flight. Runs after every write to its rows. */
export function foldQueuedRows(tx: Tx, entityType: SyncEntityType, entityId: string): void {
  const rows = tx
    .select()
    .from(syncQueue)
    .where(and(eq(syncQueue.entityType, entityType), eq(syncQueue.entityId, entityId), FOLDABLE))
    .orderBy(asc(syncQueue.id))
    .all();
  if (rows.length < 2) return;
  if (entityType === 'work_item') foldWorkItemRows(tx, rows);
  else joinRows(tx, entityType, rows, rows.find(isPending) ?? rows.at(-1)!);
}

/** Folds every item with several rows: after "Retry all", or a quit in the middle of a send. */
export function foldAllQueuedRows(tx: Tx): void {
  const items = tx
    .select({ entityType: syncQueue.entityType, entityId: syncQueue.entityId })
    .from(syncQueue)
    .where(FOLDABLE)
    .groupBy(syncQueue.entityType, syncQueue.entityId)
    .having(gt(count(), 1))
    .all();
  for (const item of items) foldQueuedRows(tx, item.entityType as SyncEntityType, item.entityId);
}

/**
 * A create takes no update in: the server ignores what a repeated create
 * carries, a create has no pull request fields, and its snapshot may have been
 * read before an edit that is queued already. The updates wait behind it
 * (sync-queue-eligible-rows.ts).
 *
 * Updates are not joined either: a field the server refuses would take the
 * others down with it. An older one gives up what a newer one sets, so no two
 * share a field and their order does not matter.
 */
function foldWorkItemRows(tx: Tx, rows: SyncQueueRow[]): void {
  const creates = rows.filter((row) => row.operation === 'create');
  if (creates.length > 1) {
    joinRows(tx, 'work_item', creates, creates.find(isPending) ?? creates.at(-1)!);
  }
  dropReplacedFields(
    tx,
    rows.filter((row) => row.operation === 'update')
  );
}

/** Takes from each update the fields a newer one sets; deletes it when none is left. */
function dropReplacedFields(tx: Tx, updates: SyncQueueRow[]): void {
  const replaced = new Set<string>();
  for (const update of [...updates].reverse()) {
    const fields = Object.entries(payloadOf(update));
    const kept = fields.filter(([field]) => !replaced.has(field));
    for (const [field] of fields) replaced.add(field);
    if (kept.length === fields.length) continue;
    const row = eq(syncQueue.id, update.id);
    if (kept.length === 0) tx.delete(syncQueue).where(row).run();
    else {
      const payload = JSON.stringify(Object.fromEntries(kept));
      tx.update(syncQueue).set({ payload }).where(row).run();
    }
  }
}

/** Folds `rows`, oldest first, into `survivor`, which keeps its own tries and backoff. */
function joinRows(
  tx: Tx,
  entityType: SyncEntityType,
  rows: SyncQueueRow[],
  survivor: SyncQueueRow
): void {
  const others = rows.filter((row) => row.id !== survivor.id);
  if (others.length === 0) return;
  const payload = rows
    .map(payloadOf)
    .reduce((older, newer) => mergeQueuePayloads(entityType, older, newer));
  // A create that was tried stays known as tried: deleting its item must reach the cloud.
  const tried = others.some((row) => row.operation === 'create' && row.lastAttemptedAt !== null);
  tx.update(syncQueue)
    .set({
      payload: JSON.stringify(payload),
      operation: rows.some((row) => row.operation === 'create') ? 'create' : 'update',
      lastAttemptedAt: survivor.lastAttemptedAt ?? (tried ? ATTEMPTED_NO_BACKOFF : null),
    })
    .where(eq(syncQueue.id, survivor.id))
    .run();
  const ids = others.map((row) => row.id);
  tx.delete(syncQueue).where(inArray(syncQueue.id, ids)).run();
}
