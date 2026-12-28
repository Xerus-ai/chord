import { describe, expect, it } from 'vitest';
import { extractEventModifiedAt, resolveEventId } from './polar-webhook.js';

/**
 * How a delivery is read. What it does to an org is tested through the real
 * route in polar-webhook-route.test.ts, and the choice between subscriptions in
 * reconcile-subscription.test.ts.
 */

const OLDER = new Date('2026-01-10T00:00:00.000Z');
const NEWER = new Date('2026-02-10T00:00:00.000Z');

/** A raw Polar payload — snake_case, as delivered over the wire. */
function payload(subscriptionId: string, modifiedAt: string): Record<string, unknown> {
  return {
    type: 'subscription.updated',
    data: {
      id: subscriptionId,
      status: 'active',
      modified_at: modifiedAt,
      created_at: '2026-01-01T00:00:00.000Z',
      metadata: { org_id: 'org_1' },
    },
  };
}

describe('per-event-id idempotency', () => {
  it('resolves both deliveries of one event to the same key from the webhook-id header', () => {
    const first = resolveEventId({ 'webhook-id': 'evt_1' }, { id: 'payload_id' });
    const retry = resolveEventId(
      { 'webhook-id': 'evt_1', 'webhook-timestamp': '1770000000' },
      { id: 'payload_id' }
    );
    expect(first).toBe('evt_1');
    expect(retry).toBe(first);
  });

  it('falls back to the payload id when the header is absent', () => {
    expect(resolveEventId({}, { id: 'evt_2' })).toBe('evt_2');
  });

  it('returns null for an unusable id so the caller can fail fast', () => {
    expect(resolveEventId({}, {})).toBeNull();
    expect(resolveEventId({ 'webhook-id': '' }, {})).toBeNull();
  });
});

describe('extractEventModifiedAt', () => {
  it('reads the subscription-object modification time, not the delivery time', () => {
    expect(extractEventModifiedAt(payload('sub_a', NEWER.toISOString()))?.toISOString()).toBe(
      NEWER.toISOString()
    );
  });

  it('falls back to created_at when the subscription was never modified', () => {
    const raw = { data: { id: 'sub_a', created_at: OLDER.toISOString() } };
    expect(extractEventModifiedAt(raw)?.toISOString()).toBe(OLDER.toISOString());
  });

  it('returns null for a missing timestamp', () => {
    expect(extractEventModifiedAt({ data: { id: 'sub_a' } })).toBeNull();
  });

  it('returns null for an unparseable timestamp rather than an Invalid Date', () => {
    expect(extractEventModifiedAt({ data: { id: 'sub_a', modified_at: 'not-a-date' } })).toBeNull();
  });
});
