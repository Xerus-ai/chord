import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSharingFixture } from '../routes/sharing/__tests__/sharing-fixture.js';

/**
 * The access rule exists twice: resolveWorkItemAccess answers for one item,
 * workItemReachableBy is its form for a query that lists items. Over a real
 * database, both must agree on every combination of what decides access.
 */
describe('workItemReachableBy against resolveWorkItemAccess (real DB)', () => {
  const f = createSharingFixture();

  beforeAll(() => f.start());
  afterAll(() => f.stop());

  type MemberRow = 'none' | 'own' | "another user's" | 'pending invite' | 'artifact only';

  const cases = [true, false].flatMap((isAuthor) =>
    (['invited', 'team'] as const).flatMap((generalAccess) =>
      [true, false].flatMap((inOrg) =>
        (['none', 'own', "another user's", 'pending invite', 'artifact only'] as MemberRow[]).map(
          (memberRow) => ({ isAuthor, generalAccess, inOrg, memberRow })
        )
      )
    )
  );

  it.each(cases)(
    'agrees: author $isAuthor, access $generalAccess, in the org $inOrg, member row $memberRow',
    async ({ isAuthor, generalAccess, inOrg, memberRow }) => {
      const { eq, and } = await import('drizzle-orm');
      const { resolveWorkItemAccess, workItemReachableBy } = await import('./resolve-access.js');
      const caller = await f.makeUser();
      const owner = await f.makeUser();
      const other = await f.makeUser();
      const orgId = await f.makeTeam(owner.id, inOrg ? [caller.id, other.id] : [other.id]);
      const id = randomUUID();
      const authorId = isAuthor ? caller.id : owner.id;
      await f.db.insert(f.s.workItems).values({
        id,
        org_id: orgId,
        creator_id: authorId,
        name: 'item',
        general_access: generalAccess,
      });
      if (memberRow !== 'none') {
        const pending = memberRow === 'pending invite';
        await f.db.insert(f.s.resourceMembers).values({
          id: randomUUID(),
          work_item_id: id,
          artifact_id: memberRow === 'artifact only' ? await f.makeArtifact(id) : null,
          user_id: pending ? null : memberRow === "another user's" ? other.id : caller.id,
          invited_email: pending ? caller.email : null,
          role: 'view',
          granted_by: authorId,
        });
      }

      const listed = await f.db
        .select({ id: f.s.workItems.id })
        .from(f.s.workItems)
        .where(and(eq(f.s.workItems.id, id), workItemReachableBy(caller.id)));

      const reaches = isAuthor || memberRow === 'own' || (generalAccess === 'team' && inOrg);
      expect((await resolveWorkItemAccess(caller.id, id)) !== null).toBe(reaches);
      expect(listed.length === 1).toBe(reaches);
    }
  );
});
