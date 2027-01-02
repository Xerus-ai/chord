import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { chordAccountService } from '@main/core/account/services/chord-account-service';
import { db } from '@main/db/client';
import { syncQueue } from '@main/db/schema-sync';
import { log } from '@main/lib/logger';
import {
  REVIVED,
  WORK_ITEM_CHILD_ENTITIES,
  type SyncEntityType,
  type SyncPayloadByEntity,
} from './sync-queue-entities';
import { foldQueuedRows } from './sync-queue-fold';
import {
  queueRowWorkItemId,
  readWorkItemCloudIdentity,
  workItemBelongsToAnotherAccount,
} from './work-item-account-ownership';

/**
 * Writes to the sync queue table (split from sync-queue-service.ts,
 * devstation-eea): merging an operation into its entity's row, queueing a
 * work item's delete, and dropping what a deleted work item still has queued.
 */

/**
 * Queues one operation, folded into what the same entity has waiting
 * (sync-queue-fold.ts): every enqueue funnels through here. A failed create, or
 * failed child row, is revived by it with fresh tries, so an item that can never
 * be created does not gain a failed row per launch.
 */
export function mergeOrInsertQueueRow<E extends SyncEntityType>(
  entityType: E,
  operation: 'create' | 'update',
  entityId: string,
  payload: SyncPayloadByEntity[E]
): void {
  // Every enqueue path funnels through here: nothing is queued for a work
  // item another account owns. processQueue purges what slipped in before
  // the profile was loaded (getCachedUserId null), so this gate and that
  // purge together are the invariant, not this gate alone.
  const workItemId = queueRowWorkItemId(entityType, entityId, payload as { work_item_id?: string });
  if (
    workItemId !== null &&
    workItemBelongsToAnotherAccount(workItemId, chordAccountService.getCachedUserId())
  ) {
    log.info('[sync-queue] not queued: work item belongs to another account', {
      entityType,
      entityId,
      workItemId,
    });
    return;
  }

  // A caller that read the item, awaited and only then enqueued (the startup
  // reconcile, provisioning) can find it deleted meanwhile: a create queued
  // now would drain after the delete and bring the item back in the cloud.
  if (entityType === 'work_item' && !readWorkItemCloudIdentity(entityId)) {
    log.info('[sync-queue] not queued: work item was deleted', { entityId, operation });
    return;
  }

  db.transaction((tx) => {
    if (entityType === 'work_item' && operation === 'create') {
      // Edits behind a create that failed for good failed with it: the cloud
      // did not have the item. They get another go behind this one.
      tx.update(syncQueue)
        .set(REVIVED)
        .where(
          and(
            eq(syncQueue.entityType, entityType),
            eq(syncQueue.entityId, entityId),
            eq(syncQueue.operation, 'update'),
            eq(syncQueue.status, 'failed')
          )
        )
        .run();
    }
    tx.insert(syncQueue)
      .values({ entityType, operation, entityId, payload: JSON.stringify(payload) })
      .run();
    foldQueuedRows(tx, entityType, entityId);
  });
}

/**
 * Queues a work item's cloud delete in place of everything still queued for
 * it. Rows of every status go: a failed create left behind is revived by
 * "Retry all" and re-creates the item (devstation-tv8n.28), and one in flight
 * records its outcome by row id, which does nothing once the row is gone.
 *
 * `cloudId` is the deleted row's cloud_id. Nothing is queued when the item
 * never left this machine: it has no cloud_id, a create is among the dropped
 * rows, and no drain claimed any of them. A create the server answered with an
 * error does not prove that (a gateway's 504 can hide a stored item), and
 * deleting an item the cloud lacks counts as delivered, so after any attempt
 * the delete is sent.
 */
export function insertWorkItemDeleteRow(entityId: string, cloudId: string | null = null): void {
  db.transaction((tx) => {
    const superseded = tx
      .delete(syncQueue)
      .where(and(eq(syncQueue.entityType, 'work_item'), eq(syncQueue.entityId, entityId)))
      .returning()
      .all();

    // Child ops (chat bulk, git state) of a deleted item would 404 forever
    // as noise in the failed-ops list — the parent is gone, not "not yet
    // there", so the child-entity requeue policy must never see them.
    purgeChildOperations(tx, entityId);

    const neverSent =
      cloudId === null &&
      superseded.some((row) => row.operation === 'create') &&
      superseded.every((row) => row.lastAttemptedAt === null);
    if (neverSent) return;

    tx.insert(syncQueue)
      .values({ entityType: 'work_item', operation: 'delete', entityId, payload: '{}' })
      .run();
  });
}

/** Drops queued child ops for a work item that is being (or was) deleted. */
export function purgeChildOperations(tx: Pick<typeof db, 'delete'>, workItemId: string): void {
  tx.delete(syncQueue)
    .where(
      or(
        and(
          inArray(syncQueue.entityType, [...WORK_ITEM_CHILD_ENTITIES]),
          eq(syncQueue.entityId, workItemId)
        ),
        // permission_request rows are keyed by requestId, not workItemId —
        // match them through the work_item_id every payload carries.
        and(
          eq(syncQueue.entityType, 'permission_request'),
          sql`json_extract(${syncQueue.payload}, '$.work_item_id') = ${workItemId}`
        ),
        and(
          eq(syncQueue.entityType, 'plan_request'),
          sql`json_extract(${syncQueue.payload}, '$.work_item_id') = ${workItemId}`
        ),
        // artifact rows are keyed by artifactId, not workItemId — match
        // them through the work_item_id their payload carries, same as the
        // request entities above.
        and(
          inArray(syncQueue.entityType, [
            'artifact',
            'artifact_version_upload',
            'artifact_comment_import',
          ]),
          sql`json_extract(${syncQueue.payload}, '$.work_item_id') = ${workItemId}`
        )
      )
    )
    .run();
}

/** Queues the import of device comments an artifact still holds (devstation-85y). */
export function queueArtifactCommentImport(workItemId: string, artifactId: string): void {
  mergeOrInsertQueueRow('artifact_comment_import', 'create', artifactId, {
    work_item_id: workItemId,
    artifact_id: artifactId,
  });
}
