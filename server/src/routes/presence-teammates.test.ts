import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSharingFixture } from './sharing/__tests__/sharing-fixture.js';

/**
 * GET /presence/online-users seeds what the socket's presence_changed updates
 * (devstation-tv8n.41): both must name the same people. The bugs this catches:
 * a user of another team in the list, a teammate missing from it, and a
 * teammate of two shared teams listed twice.
 */
describe('GET /presence/online-users', () => {
  const f = createSharingFixture();
  beforeAll(() => f.start());
  afterAll(() => f.stop());

  it('lists the caller and each teammate once, and nobody from another team', async () => {
    const [alice, bob, mallory] = [await f.makeUser(), await f.makeUser(), await f.makeUser()];
    await f.makeTeam(alice.id, [bob.id]);
    await f.makeTeam(bob.id, [alice.id]);
    await f.makeTeam(mallory.id, []);
    await f.db
      .insert(f.s.presence)
      .values([alice, bob, mallory].map(({ id }) => ({ user_id: id, status: 'online' })));

    const onlineFor = async (userId: string): Promise<string[]> => {
      const { status, body } = await f.as(userId).get('/presence/online-users');
      expect(status).toBe(200);
      return (body as { user_id: string }[]).map((row) => row.user_id).sort();
    };

    expect(await onlineFor(alice.id)).toEqual([alice.id, bob.id].sort());
    expect(await onlineFor(mallory.id)).toEqual([mallory.id]);
  });
});
