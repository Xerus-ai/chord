import { Subscription$inboundSchema } from '@polar-sh/sdk/models/components/subscription.js';
import { describe, expect, it } from 'vitest';
import { wireSubscription, type PolarSubscriptionState } from './polar-api-stand-in.js';
import { orgSubscriptionStatus, selectCurrentSubscription } from './reconcile-subscription.js';

function subscription(state: Omit<PolarSubscriptionState, 'orgId'>) {
  return Subscription$inboundSchema.parse(wireSubscription({ orgId: 'org_1', ...state }));
}

const JAN = '2026-01-01T00:00:00Z';
const FEB = '2026-02-01T00:00:00Z';

describe('selectCurrentSubscription', () => {
  it.each([
    {
      name: 'a live one over a newer one that ended',
      winner: { id: 'live', createdAt: JAN },
      loser: { id: 'ended', createdAt: FEB, status: 'canceled' },
    },
    {
      name: 'a live one over a newer checkout whose first payment is pending',
      winner: { id: 'live', createdAt: JAN },
      loser: { id: 'pending', createdAt: FEB, status: 'incomplete' },
    },
    {
      name: 'a paid-up one over a newer one that is past due',
      winner: { id: 'paid', createdAt: JAN },
      loser: { id: 'late', createdAt: FEB, status: 'past_due' },
    },
    {
      name: 'a renewing one over a newer one that ends with its period',
      winner: { id: 'renewing', createdAt: JAN },
      loser: { id: 'ending', createdAt: FEB, cancelAtPeriodEnd: true },
    },
    {
      name: 'the newer of two renewing ones',
      winner: { id: 'new', createdAt: FEB },
      loser: { id: 'old', createdAt: JAN },
    },
    {
      name: 'a past-due one over one that ended',
      winner: { id: 'late', createdAt: JAN, status: 'past_due' },
      loser: { id: 'unpaid', createdAt: FEB, status: 'unpaid' },
    },
  ])('picks $name', ({ winner, loser }) => {
    const [a, b] = [subscription(winner), subscription(loser)];
    expect(selectCurrentSubscription([a, b])?.id).toBe(winner.id);
    expect(selectCurrentSubscription([b, a])?.id).toBe(winner.id);
  });

  it('picks nothing from nothing', () => {
    expect(selectCurrentSubscription([])).toBeNull();
  });
});

describe('orgSubscriptionStatus', () => {
  it.each([
    [{ status: 'active' }, 'active'],
    [{ status: 'trialing' }, 'active'],
    // Still running, but it ends with the period: the billing card says until when.
    [{ status: 'active', cancelAtPeriodEnd: true }, 'canceled'],
    [{ status: 'past_due' }, 'past_due'],
    [{ status: 'canceled' }, 'revoked'],
    [{ status: 'unpaid' }, 'revoked'],
    [{ status: 'incomplete' }, 'incomplete'],
    [{ status: 'paused' }, 'paused'],
  ])('reads %j as %s', (state, expected) => {
    expect(orgSubscriptionStatus(subscription({ id: 'sub', ...state }))).toBe(expected);
  });
});
