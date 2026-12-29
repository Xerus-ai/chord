import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgMemberships } from '../db/schema.js';

/**
 * Who shares a team with a user, read from org_memberships. Never the token's
 * org_id claim: it is null for a normal sign-in and can name a team the user
 * has left. Both return a query, to await or to nest in a larger one.
 */
export function callerOrgIds(userId: string) {
  return db
    .select({ org_id: orgMemberships.org_id })
    .from(orgMemberships)
    .where(eq(orgMemberships.user_id, userId));
}

/** One row per teammate however many teams are shared; includes the user, unless in no team. */
export function orgTeammateIds(userId: string) {
  return db
    .selectDistinct({ user_id: orgMemberships.user_id })
    .from(orgMemberships)
    .where(inArray(orgMemberships.org_id, callerOrgIds(userId)));
}
