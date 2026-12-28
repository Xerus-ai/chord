import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { Webhook } from 'standardwebhooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';
import type { ServerSchema } from '../db/server-schema.js';
import { createTestDatabase } from '../db/test-database.js';
import {
  PolarApiStandIn,
  wireSubscription,
  type PolarSubscriptionState,
} from './polar-api-stand-in.js';

/**
 * Signed Polar deliveries through the real raw-body route, against a real
 * database. A webhook is only a trigger: the org ends up as Polar's current
 * subscriptions say, whatever order, however often and for whichever
 * subscription the events arrive.
 */
const SECRET = 'polar_whs_test_secret';

describe('POST /billing/webhooks/polar (real DB)', () => {
  const testDb = createTestDatabase();
  vi.stubEnv('DATABASE_URL', testDb.url);
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_test');
  vi.stubEnv('DEV_MODE', '');
  vi.stubEnv('POLAR_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar_oat_test');
  vi.stubEnv('POLAR_ENVIRONMENT', '');

  const polar = new PolarApiStandIn();
  let db: Database;
  let s: ServerSchema;
  let server: Server;
  let url: string;
  let orgId: string;

  beforeAll(async () => {
    await testDb.start();
    ({ db } = await import('../db/client.js'));
    ({ serverSchema: s } = await import('../db/server-schema.js'));
    const { createApp } = await import('../server.js');
    const { ConnectionManager } = await import('../ws/connection-manager.js');
    server = createServer(createApp(new ConnectionManager()));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/billing/webhooks/polar`;
    polar.install();
  });

  afterAll(async () => {
    polar.uninstall();
    await new Promise((resolve) => server.close(resolve));
    await testDb.stop();
  });

  beforeEach(async () => {
    polar.reset();
    orgId = `org_${randomUUID()}`;
    await db.insert(s.organizations).values({ id: orgId, name: 'Billing Org' });
  });

  async function deliver(type: string, data: unknown, eventId = `evt_${randomUUID()}`) {
    const body = JSON.stringify({ type, timestamp: new Date().toISOString(), data });
    const sentAt = new Date();
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': eventId,
        'webhook-timestamp': String(Math.floor(sentAt.getTime() / 1000)),
        'webhook-signature': new Webhook(Buffer.from(SECRET).toString('base64')).sign(
          eventId,
          sentAt,
          body
        ),
      },
      body,
    });
    return { status: response.status, body: await response.json(), eventId };
  }

  /** Changes the subscription at Polar and returns the payload Polar sends for that change. */
  function change(state: Omit<PolarSubscriptionState, 'orgId'>) {
    polar.set({ orgId, ...state });
    return wireSubscription(polar.get(state.id));
  }

  async function org() {
    const [row] = await db.select().from(s.organizations).where(eq(s.organizations.id, orgId));
    return row;
  }

  async function recorded(eventId: string) {
    return db.select().from(s.polarWebhookEvents).where(eq(s.polarWebhookEvents.event_id, eventId));
  }

  const createA = () => change({ id: 'sub_a', seats: 10, createdAt: '2026-01-01T00:00:00Z' });
  const cancelA = () =>
    change({ id: 'sub_a', cancelAtPeriodEnd: true, modifiedAt: '2026-01-10T00:00:00Z' });
  const createB = () =>
    change({
      id: 'sub_b',
      seats: 20,
      customerId: 'cus_2',
      createdAt: '2026-01-15T00:00:00Z',
      currentPeriodEnd: '2026-02-15T00:00:00Z',
    });
  const endA = () =>
    change({ id: 'sub_a', status: 'canceled', modifiedAt: '2026-02-01T00:00:00Z' });

  const ON_B = {
    plan: 'pro',
    seat_limit: 20,
    subscription_status: 'active',
    polar_subscription_id: 'sub_b',
    polar_customer_id: 'cus_2',
    current_period_end: new Date('2026-02-15T00:00:00Z'),
  };

  it('keeps an org on its new subscription when the one it replaced ends', async () => {
    await deliver('subscription.created', createA());
    expect(await org()).toMatchObject({ plan: 'pro', seat_limit: 10, polar_customer_id: 'cus_1' });
    await deliver('subscription.canceled', cancelA());
    expect(await org()).toMatchObject({
      plan: 'pro',
      seat_limit: 10,
      subscription_status: 'canceled',
      current_period_end: new Date('2026-02-01T00:00:00Z'),
    });
    await deliver('subscription.created', createB());
    expect(await org()).toMatchObject(ON_B);

    expect((await deliver('subscription.revoked', endA())).status).toBe(200);
    expect(await org()).toMatchObject(ON_B);

    const endB = change({
      id: 'sub_b',
      status: 'canceled',
      modifiedAt: '2026-02-15T00:00:00Z',
    });
    await deliver('subscription.revoked', endB);
    expect(await org()).toMatchObject({
      plan: 'free',
      seat_limit: 5,
      subscription_status: 'revoked',
      polar_subscription_id: 'sub_b',
    });
  });

  it('reaches the same state when the deliveries arrive in reverse', async () => {
    const [createdA, canceledA, createdB, revokedA] = [createA(), cancelA(), createB(), endA()];
    await deliver('subscription.revoked', revokedA);
    expect(await org()).toMatchObject(ON_B);
    await deliver('subscription.created', createdB);
    await deliver('subscription.canceled', canceledA);
    await deliver('subscription.created', createdA);
    expect(await org()).toMatchObject(ON_B);
  });

  it('logs a repeated event once, and repairs an org that is not on its plan', async () => {
    createB();
    const first = await deliver('subscription.revoked', endA());
    expect(first.body).toEqual({ received: true });
    // As an earlier server version left it: downgraded while sub_b is paid for.
    await db
      .update(s.organizations)
      .set({ plan: 'free', seat_limit: 5, subscription_status: 'revoked' })
      .where(eq(s.organizations.id, orgId));

    const second = await deliver('subscription.revoked', endA(), first.eventId);
    expect(second).toMatchObject({ status: 200, body: { received: true, duplicate: true } });
    expect(await org()).toMatchObject(ON_B);
    expect(await recorded(first.eventId)).toMatchObject([
      { event_type: 'subscription.revoked', org_id: orgId, payload: { data: { id: 'sub_a' } } },
    ]);
  });

  it('answers 5xx, and keeps the plan, for a status it does not know', async () => {
    await deliver('subscription.created', createA());
    const unknown = change({ id: 'sub_a', status: 'grace', modifiedAt: '2026-01-20T00:00:00Z' });
    expect((await deliver('subscription.updated', unknown)).status).toBe(500);
    expect(await org()).toMatchObject({ plan: 'pro', seat_limit: 10 });
  });

  it('answers 5xx while Polar is unavailable, and applies the redelivery', async () => {
    const created = createA();
    polar.failWith = 503;
    const failed = await deliver('subscription.created', created);
    expect(failed.status).toBe(500);
    expect(await recorded(failed.eventId)).toHaveLength(1);
    expect(await org()).toMatchObject({ plan: 'free', seat_limit: 5 });

    polar.failWith = null;
    expect((await deliver('subscription.created', created, failed.eventId)).status).toBe(200);
    expect(await org()).toMatchObject({ plan: 'pro', seat_limit: 10 });
  });

  it('answers 5xx when Polar still serves state older than the event', async () => {
    await deliver('subscription.created', createA());
    const revoked = wireSubscription({
      ...polar.get('sub_a'),
      status: 'canceled',
      modifiedAt: '2026-02-01T00:00:00Z',
    });
    const early = await deliver('subscription.revoked', revoked);
    expect(early.status).toBe(500);

    endA();
    expect((await deliver('subscription.revoked', revoked, early.eventId)).status).toBe(200);
    expect(await org()).toMatchObject({ plan: 'free', seat_limit: 5 });
  });

  it('answers 5xx when Polar does not list the subscription the event is about', async () => {
    await deliver('subscription.created', createA());
    const unlisted = wireSubscription({ id: 'sub_unlisted', orgId });
    expect((await deliver('subscription.updated', unlisted)).status).toBe(500);
    expect(await org()).toMatchObject({ plan: 'pro', polar_subscription_id: 'sub_a' });
  });

  it('does not let a slow answer with old state overwrite a newer one', async () => {
    const created = createA();
    const hold = polar.holdNextResponse();
    const slow = deliver('subscription.created', created);
    await hold.reached;
    await deliver('subscription.revoked', endA());
    hold.release();
    expect((await slow).status).toBe(200);
    expect(await org()).toMatchObject({ plan: 'free', seat_limit: 5 });
  });

  it('finds the live subscription past the first page of ended ones', async () => {
    for (let i = 0; i < 100; i++) change({ id: `sub_old_${i}`, status: 'canceled' });
    await deliver('subscription.created', createB());
    expect(await org()).toMatchObject(ON_B);
  });

  it('ignores the subscriptions of another org', async () => {
    polar.set({ id: 'sub_other', orgId: 'org_other', createdAt: '2026-03-01T00:00:00Z' });
    await deliver('subscription.created', createB());
    await deliver('subscription.revoked', change({ id: 'sub_b', status: 'canceled' }));
    expect(await org()).toMatchObject({ plan: 'free', polar_subscription_id: 'sub_b' });
  });

  it('keeps pro through a past-due payment and takes it away once Polar gives up', async () => {
    await deliver('subscription.created', createA());
    const late = change({ id: 'sub_a', status: 'past_due', modifiedAt: '2026-01-20T00:00:00Z' });
    await deliver('subscription.past_due', late);
    expect(await org()).toMatchObject({
      plan: 'pro',
      seat_limit: 10,
      subscription_status: 'past_due',
    });
    const unpaid = change({ id: 'sub_a', status: 'unpaid', modifiedAt: '2026-02-20T00:00:00Z' });
    await deliver('subscription.revoked', unpaid);
    expect(await org()).toMatchObject({ plan: 'free', seat_limit: 5 });
  });

  it('leaves the manually assigned plan and seats of a custom org alone', async () => {
    await db
      .update(s.organizations)
      .set({ plan: 'custom', seat_limit: 200 })
      .where(eq(s.organizations.id, orgId));
    await deliver('subscription.created', createA());
    await deliver('subscription.revoked', endA());
    expect(await org()).toMatchObject({
      plan: 'custom',
      seat_limit: 200,
      subscription_status: 'revoked',
    });
  });

  it('logs an event that changes no plan, without asking Polar', async () => {
    polar.failWith = 500;
    const other = await deliver('order.created', { id: 'order_1' });
    expect(other.status).toBe(200);
    expect(await recorded(other.eventId)).toMatchObject([{ event_type: 'order.created' }]);

    const foreign = { ...wireSubscription({ id: 'sub_x', orgId }), metadata: {} };
    const unmapped = await deliver('subscription.updated', foreign);
    expect(unmapped.status).toBe(200);
    expect(await recorded(unmapped.eventId)).toMatchObject([{ org_id: null }]);
  });

  it('refuses a delivery whose signature does not match', async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': 'evt_forged',
        'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
        'webhook-signature': 'v1,bm90LWEtc2lnbmF0dXJl',
      },
      body: JSON.stringify({ type: 'subscription.created', data: createA() }),
    });
    expect(response.status).toBe(401);
    expect(await recorded('evt_forged')).toEqual([]);
    expect(await org()).toMatchObject({ plan: 'free' });
  });
});
