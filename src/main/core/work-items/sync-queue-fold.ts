import { and, asc, count, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '@main/db/client';
import { syncQueue, type SyncQueueRow } from '@main/db/schema-sync';
import { workItems } from '@main/db/schema-work-items';
import {
  ATTEMPTED_NO_BACKOFF,
  mergeQueuePayloads,
  type SyncEntityType,
  type SyncPayloadByEntity,
} from './sync-queue-entities';

/**
 * One undelivered change per item (devstation-zb8y.14). A row in flight cannot
 * take a newer edit in, so that edit gets a row of its own; once the first
 * comes back undelivered the two are folded here, newer values over older ones.
 * Left apart, the older one backs off, is sent last and wins in the cloud.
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
  if (entityType === 'work_item') foldWorkItemRows(tx, entityId, rows);
  else joinRows(tx, entityType, rows, rows.find(isPending) ?? rows.at(-1)!);
}

/** Folds every item that has several rows: what an older build left, or "Retry all" revived. */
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
 * A work item's create and its updates are different requests. The server
 * answers a repeated create with the item it stored and ignores what the repeat
 * carries, so a create takes edits in only while the cloud cannot have the item;
 * after that they wait behind it in one update.
 */
function foldWorkItemRows(tx: Tx, entityId: string, rows: SyncQueueRow[]): void {
  dropReplacedFields(tx, rows);
  const pending = rows.filter(isPending);
  const creates = rows.filter((row) => row.operation === 'create');
  const updates = pending.filter((row) => row.operation === 'update');
  const create = creates.find(isPending) ?? creates.at(-1);

  if (create && isPending(create) && !mayBeInCloud(tx, entityId, creates)) {
    joinRows(tx, 'work_item', pending, create);
    return;
  }
  if (create) joinRows(tx, 'work_item', creates, create);
  if (updates.length > 0) joinRows(tx, 'work_item', updates, updates[0]);
}

function mayBeInCloud(tx: Tx, entityId: string, creates: SyncQueueRow[]): boolean {
  if (creates.some((row) => row.lastAttemptedAt !== null)) return true;
  const inFlight = tx
    .select({ id: syncQueue.id })
    .from(syncQueue)
    .where(
      and(
        eq(syncQueue.entityType, 'work_item'),
        eq(syncQueue.entityId, entityId),
        eq(syncQueue.operation, 'create'),
        eq(syncQueue.status, 'processing')
      )
    )
    .get();
  if (inFlight) return true;
  const item = tx
    .select({ cloudId: workItems.cloudId })
    .from(workItems)
    .where(eq(workItems.id, entityId))
    .get();
  return item !== undefined && item.cloudId !== null;
}

/**
 * A failed update gives up what a newer waiting row sets, or "Retry all" would
 * send the older value last. The rest stays failed and is not added to the
 * newer row: a field the server refuses would fail that one too.
 */
function dropReplacedFields(tx: Tx, rows: SyncQueueRow[]): void {
  for (const failed of rows) {
    if (isPending(failed) || failed.operation !== 'update') continue;
    const replaced = new Set(
      rows
        .filter((row) => isPending(row) && row.id > failed.id)
        .flatMap((row) => Object.keys(payloadOf(row)))
    );
    const fields = Object.entries(payloadOf(failed));
    const kept = fields.filter(([field]) => !replaced.has(field));
    if (kept.length === fields.length) continue;
    const row = eq(syncQueue.id, failed.id);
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
