import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSharingFixture } from './sharing/__tests__/sharing-fixture.js';

/**
 * The org-wide listings (team pulse and presence) over the real routes and a
 * real database: a work item appears in them only for someone who can open it.
 */
describe('work items in the org-wide listings (real DB)', () => {
  const f = createSharingFixture();

  beforeAll(() => f.start());
  afterAll(() => f.stop());

  async function setup() {
    const author = await f.makeUser();
    const teammate = await f.makeUser();
    const orgId = await f.makeTeam(author.id, [teammate.id]);
    return { author, teammate, orgId };
  }

  /** A work item with everything the listings could give away, and its author present in it. */
  async function makeItem(
    authorId: string,
    orgId: string,
    generalAccess: 'invited' | 'team',
    lastSeen = new Date()
  ) {
    const id = randomUUID();
    const secrets = {
      name: `name-${id}`,
      pr_url: `https://github.com/acme/repo/pull/${id}`,
      repo_name: `repo-${id}`,
      branch_name: `branch-${id}`,
    };
    await f.db.insert(f.s.workItems).values({
      id,
      org_id: orgId,
      creator_id: authorId,
      general_access: generalAccess,
      pr_number: 7,
      ...secrets,
    });
    await f.db.insert(f.s.presence).values({
      user_id: authorId,
      work_item_id: id,
      status: 'online',
      last_seen: lastSeen,
    });
    return { id, ...secrets };
  }

  async function share(
    workItemId: string,
    authorId: string,
    userId: string,
    artifactId: string | null = null
  ) {
    await f.db.insert(f.s.resourceMembers).values({
      id: randomUUID(),
      work_item_id: workItemId,
      artifact_id: artifactId,
      user_id: userId,
      role: 'view',
      granted_by: authorId,
    });
  }

  async function listings(callerId: string, orgId: string) {
    const caller = f.as(callerId);
    const read = async (path: string) => {
      const res = await caller.get(path);
      expect(res.status, path).toBe(200);
      return res;
    };
    return {
      activity: await read(`/team-pulse/${orgId}/activity`),
      context: await read(`/team-pulse/${orgId}/activity-context`),
      online: await read('/presence/online-users'),
      summary: await read('/presence/summary/by-work-item'),
    };
  }

  type Item = Awaited<ReturnType<typeof makeItem>>;
  type Listings = Awaited<ReturnType<typeof listings>>;

  /** Every listing whose raw answer carries anything of the item: its id is part of each value. */
  function listingsNaming(all: Listings, item: Item): string[] {
    return Object.entries(all)
      .filter(([, res]) => res.text.includes(item.id))
      .map(([name]) => name);
  }

  function expectShownEverywhere(all: Listings, item: Item, authorId: string) {
    expect(all.activity.body).toContainEqual(
      expect.objectContaining({ user_id: authorId, work_item_id: item.id })
    );
    const member = all.context.body.find((m: { user_id: string }) => m.user_id === authorId);
    expect(member.work_items).toContainEqual(
      expect.objectContaining({
        name: item.name,
        pr_url: item.pr_url,
        repo_name: item.repo_name,
        branch_name: item.branch_name,
      })
    );
    expect(all.online.body).toContainEqual(
      expect.objectContaining({
        user_id: authorId,
        work_item_id: item.id,
        work_item_name: item.name,
      })
    );
    expect(all.summary.body).toContainEqual(
      expect.objectContaining({ work_item_id: item.id, work_item_name: item.name })
    );
  }

  it('hides an invited-only item from a teammate who was not invited, and still shows its author online', async () => {
    const { author, teammate, orgId } = await setup();
    const item = await makeItem(author.id, orgId, 'invited');

    expect((await f.as(teammate.id).get(`/work-items/${item.id}`)).status).toBe(404);
    const all = await listings(teammate.id, orgId);

    expect(listingsNaming(all, item)).toEqual([]);
    expect(all.activity.body).toContainEqual(
      expect.objectContaining({ user_id: author.id, status: 'online', work_item_id: null })
    );
    expect(all.online.body).toContainEqual(
      expect.objectContaining({
        user_id: author.id,
        status: 'online',
        work_item_id: null,
        work_item_name: null,
      })
    );
    expect(all.context.body).toContainEqual(
      expect.objectContaining({ user_id: author.id, status: 'online', work_items: [] })
    );
  });

  it('shows a team item to every teammate', async () => {
    const { author, teammate, orgId } = await setup();
    const item = await makeItem(author.id, orgId, 'team');

    expectShownEverywhere(await listings(teammate.id, orgId), item, author.id);
  });

  it('shows an invited-only item to its author and to an invited member', async () => {
    const { author, teammate, orgId } = await setup();
    const item = await makeItem(author.id, orgId, 'invited');
    await share(item.id, author.id, teammate.id);

    expectShownEverywhere(await listings(author.id, orgId), item, author.id);
    expectShownEverywhere(await listings(teammate.id, orgId), item, author.id);
  });

  it('hides the item from someone who was shared only one of its artifacts', async () => {
    const { author, teammate, orgId } = await setup();
    const item = await makeItem(author.id, orgId, 'invited');
    await share(item.id, author.id, teammate.id, await f.makeArtifact(item.id));

    expect(listingsNaming(await listings(teammate.id, orgId), item)).toEqual([]);
  });

  it("hides a team item of a teammate's other org", async () => {
    const { author, teammate, orgId } = await setup();
    const otherOrgId = await f.makeTeam(author.id, []);
    const item = await makeItem(author.id, otherOrgId, 'team');

    expect(listingsNaming(await listings(teammate.id, orgId), item)).toEqual([]);
  });

  // The pulse of an org is read by all of it, so an item of the caller's
  // other org must stay out even though the caller can open it.
  it('keeps the items of another org of the caller out of activity-context', async () => {
    const { author, teammate, orgId } = await setup();
    const otherOrgId = await f.makeTeam(author.id, [teammate.id]);
    const item = await makeItem(author.id, otherOrgId, 'team');

    const { context } = await listings(teammate.id, orgId);
    const other = await listings(teammate.id, otherOrgId);

    expect(context.text).not.toContain(item.id);
    expect(other.context.text).toContain(item.name);
  });

  it("leaves the caller's own items out of shared-with-me", async () => {
    const { author, teammate, orgId } = await setup();
    const own = await makeItem(author.id, orgId, 'team');
    const theirs = await makeItem(teammate.id, orgId, 'team');

    const { body } = await f.as(author.id).get('/work-items/shared-with-me');

    const ids = body.map((row: { id: string }) => row.id);
    expect(ids).toContain(theirs.id);
    expect(ids).not.toContain(own.id);
  });

  // Clients keep the first row of each user, so a hidden item must not take
  // the place of the one the caller may see.
  it('lists the item a person may see before a hidden one they were in more recently', async () => {
    const { author, teammate, orgId } = await setup();
    const visible = await makeItem(author.id, orgId, 'team', new Date(Date.now() - 60_000));
    await makeItem(author.id, orgId, 'invited');

    const { online } = await listings(teammate.id, orgId);

    const authorRows = online.body.filter((row: { user_id: string }) => row.user_id === author.id);
    expect(authorRows[0].work_item_id).toBe(visible.id);
  });
});
