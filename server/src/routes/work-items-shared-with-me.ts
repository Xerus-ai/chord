import { and, desc, ne } from 'drizzle-orm';
import type { Router } from 'express';
import { workItemReachableBy } from '../access/resolve-access.js';
import { db } from '../db/client.js';
import { workItems } from '../db/schema.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  listArtifactsSharedAlone,
  ownerOf,
  readArtifactsOnlyHeaders,
  readWorkItemOwners,
} from './work-item-headers.js';
import { fetchSessionsForWorkItems } from './work-item-sessions.js';
import { fetchWorktreesForWorkItems } from './work-item-worktrees.js';

/**
 * GET /work-items/shared-with-me: every other author's work item the caller
 * reaches, with its owner. With `?include=artifacts`, also each work item
 * reached only through artifacts shared alone, as a header (shared-items
 * design §5, `access_scope: 'artifacts'`).
 */
export function registerSharedWithMeRoute(router: Router): void {
  router.get('/shared-with-me', async (req, res) => {
    const { user } = req as unknown as AuthenticatedRequest;

    // Items reached through the work item itself, not only through artifacts.
    const items = await db
      .select()
      .from(workItems)
      .where(and(ne(workItems.creator_id, user.userId), workItemReachableBy(user.userId)))
      .orderBy(desc(workItems.updated_at));

    const urgencyOrder: Record<string, number> = {
      review: 0,
      brainstorm: 1,
      plan: 2,
      build: 3,
    };
    const statusOrder: Record<string, number> = {
      urgent: 0,
      active: 1,
      paused: 2,
      done: 3,
    };

    const sorted = items.sort((a, b) => {
      const sa = statusOrder[a.status] ?? 2;
      const sb = statusOrder[b.status] ?? 2;
      if (sa !== sb) return sa - sb;

      const pa = urgencyOrder[a.workflow_phase ?? 'build'] ?? 3;
      const pb = urgencyOrder[b.workflow_phase ?? 'build'] ?? 3;
      if (pa !== pb) return pa - pb;

      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });

    // One bulk query for every item's worktrees instead of one per item
    // (T0.8) — feeds the sidebar's Team sub-rows on the shared-with-me list.
    const ids = sorted.map((item) => item.id);
    const [worktreesByWorkItem, sessionsByWorkItem] = await Promise.all([
      fetchWorktreesForWorkItems(ids),
      // Same bulk-not-per-item rule: the session registry feeds a
      // participant's thread tabs, so the shared-with-me list carries it.
      fetchSessionsForWorkItems(ids),
    ]);
    const owners = await readWorkItemOwners(ids);
    const rows = sorted.map((item) => ({
      ...item,
      ...ownerOf(owners, item.id),
      access_scope: 'work_item' as const,
      worktrees: worktreesByWorkItem.get(item.id) ?? [],
      sessions: sessionsByWorkItem.get(item.id) ?? [],
    }));
    // Items reached only through artifacts shared alone: a header each, for
    // clients that ask (older ones would read them as whole work items).
    if (req.query.include !== 'artifacts') {
      res.json(rows);
      return;
    }
    const shared = await listArtifactsSharedAlone(user.userId, { sharedWithUser: true });
    res.json([...rows, ...(await readArtifactsOnlyHeaders(shared))]);
  });
}
