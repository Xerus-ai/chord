import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgMemberships } from '../db/schema.js';

/**
 * The user and everyone who shares a team with them, one row each however many
 * teams are shared; no row for a user in no team. Read from org_memberships,
 * never the token's org_id claim: it is null for a normal sign-in and can name
 * a team the user has left. Returns a query, to await or to nest in a larger one.
 */
export function orgTeammateIds(userId: string) {
  const orgsOfUser = db
    .select({ org_id: orgMemberships.org_id })
    .from(orgMemberships)
    .where(eq(orgMemberships.user_id, userId));
  return db
    .selectDistinct({ user_id: orgMemberships.user_id })
    .from(orgMemberships)
    .where(inArray(orgMemberships.org_id, orgsOfUser));
}
