import { and, eq, inArray, like, notExists, sql } from 'drizzle-orm';
import { db } from '@main/db/client';
import { syncQueue, type SyncQueueRow } from '@main/db/schema-sync';
import { workItems } from '@main/db/schema-work-items';
import { REVIVED } from './sync-queue-entities';
import { QUEUE_ROW_WORK_ITEM_ID_SQL } from './work-item-account-ownership';

/**
 * Creates and updates of a work item that no longer exists here. Its delete is
 * not one of them: that row outlives the item by design.
 */
const WRITES_OF_DELETED_WORK_ITEMS = and(
  eq(syncQueue.entityType, 'work_item'),
  inArray(syncQueue.operation, ['create', 'update']),
  notExists(
    db.select({ id: workItems.id }).from(workItems).where(eq(workItems.id, syncQueue.entityId))
  )
);

const CONFLICT_ERROR_PREFIX = 'HTTP 409:';

/** The server's answer to a create whose id another creator holds. */
function isCreateRefusedAsAnotherAccounts(row: SyncQueueRow): boolean {
  return row.operation === 'create' && !!row.errorMessage?.startsWith(CONFLICT_ERROR_PREFIX);
}

/**
 * Replaces the creates and updates builds before devstation-tv8n.28 left
 * queued for deleted work items: sent, a create brings its item back in the
 * cloud. "Retry all" in such a build may already have done that, so an item
 * with a create keeps, or gets, a delete; not one whose create was answered
 * 409, which is another account's. An update alone is dropped and the item
 * stays in the cloud: no row says who deleted it, and a wrong delete cannot be
 * undone. Runs at startup, idempotent; returns the items.
 */
export function replaceWritesOfDeletedWorkItems(): number {
  return db.transaction((tx) => {
    const removed = tx.delete(syncQueue).where(WRITES_OF_DELETED_WORK_ITEMS).returning().all();
    const workItemIds = new Set(removed.map((row) => row.entityId));
    if (workItemIds.size === 0) return 0;

    const deletes = tx
      .select({ workItemId: syncQueue.entityId })
      .from(syncQueue)
      .where(
        and(eq(syncQueue.entityType, 'work_item'), inArray(syncQueue.entityId, [...workItemIds]))
      )
      .all();
    const settled = new Set([
      ...deletes.map((row) => row.workItemId),
      ...removed.filter(isCreateRefusedAsAnotherAccounts).map((row) => row.entityId),
    ]);
    const created = new Set(
      removed.filter((row) => row.operation === 'create').map((row) => row.entityId)
    );
    const owed = [...created].filter((id) => !settled.has(id));
    if (owed.length > 0) {
      tx.insert(syncQueue)
        .values(
          owed.map((entityId) => ({
            entityType: 'work_item',
            operation: 'delete',
            entityId,
            payload: '{}',
          }))
        )
        .run();
    }
    return workItemIds.size;
  });
}

/**
 * Throws when a failed row would re-create or patch a deleted work item.
 * Deleting an item drops its rows, nothing queues one afterwards and startup
 * replaces older builds' leftovers, so a row found here is a defect in one of those.
 */
export function assertNoFailedWritesOfDeletedWorkItems(): void {
  const orphans = db
    .select({ id: syncQueue.id, operation: syncQueue.operation, entityId: syncQueue.entityId })
    .from(syncQueue)
    .where(and(eq(syncQueue.status, 'failed'), WRITES_OF_DELETED_WORK_ITEMS))
    .all();
  if (orphans.length === 0) return;
  const rows = orphans.map((row) => `${row.operation} ${row.entityId} (row ${row.id})`).join(', ');
  throw new Error(`Failed sync operations of deleted work items cannot be retried: ${rows}`);
}

/**
 * One failed create row per entity. Builds before devstation-as2 inserted a
 * fresh work-item create on every startup reconcile once the previous one
 * had failed (mergeOrInsert only merged into PENDING rows), so a single
 * unsyncable item stacked one failed row per launch — 132 rows for 13 items
 * in the field. mergeOrInsert now revives the failed row in place; this
 * removes the stacks those builds left behind, keeping the newest row of
 * each (its payload is the most recent snapshot). Runs at startup, idempotent.
 */
export function collapseDuplicateFailedCreates(): number {
  const result = db.run(sql`
    DELETE FROM ${syncQueue}
    WHERE ${syncQueue.status} = 'failed'
      AND ${syncQueue.operation} = 'create'
      AND ${syncQueue.id} NOT IN (
        SELECT MAX(newest.id) FROM sync_queue AS newest
        WHERE newest.status = 'failed' AND newest.operation = 'create'
        GROUP BY newest.entity_type, newest.entity_id
      )
  `);
  return Number(result.changes);
}

/**
 * Builds before devstation-as2 failed a work-item create the server answered
 * 409 (the id is another creator's). This build settles that answer instead:
 * the item is marked another account's and everything queued for it is
 * dropped (sync-queue-service.ts). The old verdicts, and the failed rows of
 * the same items, would read as failures on the first launch after upgrading
 * until the reconcile that follows sign-in re-sent them. Back to pending with
 * a fresh budget, the first drain settles them: the create goes first (its
 * children wait for it, sync-queue-eligible-rows.ts) and takes the rest with
 * it. Runs at startup; a no-op once they have settled.
 */
export function reviveCreatesFailedOnConflict(): number {
  return db.transaction((tx) => {
    const conflicted = tx
      .select({ workItemId: syncQueue.entityId })
      .from(syncQueue)
      .where(
        and(
          eq(syncQueue.entityType, 'work_item'),
          eq(syncQueue.operation, 'create'),
          eq(syncQueue.status, 'failed'),
          like(syncQueue.errorMessage, `${CONFLICT_ERROR_PREFIX}%`)
        )
      )
      .all()
      .map((row) => row.workItemId);
    if (conflicted.length === 0) return 0;

    const result = tx
      .update(syncQueue)
      .set(REVIVED)
      .where(and(eq(syncQueue.status, 'failed'), inArray(QUEUE_ROW_WORK_ITEM_ID_SQL, conflicted)))
      .run();
    return Number(result.changes);
  });
}
