import type { Subscription } from '@polar-sh/sdk/models/components/subscription.js';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { organizations } from '../db/schema.js';
import { FREE_PLAN_SEAT_LIMIT, listOrgSubscriptions, proPlanSeatLimit } from './polar-client.js';

/** The webhook event that triggered a reconcile: what the answer from Polar must already show. */
export interface ReconcileTrigger {
  orgId: string;
  subscriptionId: string;
  modifiedAt: Date | null;
}

const MAX_ATTEMPTS = 3;

// past_due is recoverable: Polar is still retrying the payment, and revokes the
// subscription (status `unpaid` or `canceled`) once it gives up.
const LIVE_STATUSES = new Set<string>(['active', 'trialing', 'past_due']);
// No access: never paid, given up on, ended, or paused (Polar does not bill it).
const ENDED_STATUSES = new Set<string>([
  'incomplete',
  'incomplete_expired',
  'unpaid',
  'canceled',
  'paused',
]);

function isLive(subscription: Subscription): boolean {
  if (LIVE_STATUSES.has(subscription.status)) return true;
  if (ENDED_STATUSES.has(subscription.status)) return false;
  // The SDK passes new statuses through. Guessing could end a paid plan.
  throw new Error(`Unknown Polar status '${subscription.status}' on ${subscription.id}`);
}

/** Higher wins: live, then paid up, then not ending at the end of its period. */
function rank(subscription: Subscription): number {
  if (!isLive(subscription)) return 0;
  if (subscription.status === 'past_due') return 1;
  return subscription.cancelAtPeriodEnd ? 2 : 3;
}

/**
 * The one subscription that decides an org's plan. An org can hold several:
 * cancelling at period end and subscribing again leaves the old one running
 * beside the new one. The newest wins among equals.
 */
export function selectCurrentSubscription(subscriptions: Subscription[]): Subscription | null {
  const [current] = [...subscriptions].sort(
    (a, b) => rank(b) - rank(a) || b.createdAt.getTime() - a.createdAt.getTime()
  );
  return current ?? null;
}

/** Polar's subscription state in the org row's vocabulary, which the billing card reads. */
export function orgSubscriptionStatus(subscription: Subscription): string {
  switch (subscription.status) {
    case 'active':
    case 'trialing':
      return subscription.cancelAtPeriodEnd ? 'canceled' : 'active';
    case 'canceled':
    case 'unpaid':
      return 'revoked';
    default:
      return subscription.status;
  }
}

/**
 * Plan and seats, or nothing when the subscription does not decide them: a
 * `custom` plan is assigned by hand, and an org that is not on pro has no
 * entitlement to take away. Members over the free limit keep their membership;
 * the limit only gates new invites.
 */
function planUpdate(
  currentPlan: string,
  subscription: Subscription
): { plan?: string; seat_limit?: number } {
  if (currentPlan === 'custom') return {};
  if (isLive(subscription)) {
    return { plan: 'pro', seat_limit: subscription.seats ?? proPlanSeatLimit() };
  }
  return currentPlan === 'pro' ? { plan: 'free', seat_limit: FREE_PLAN_SEAT_LIMIT } : {};
}

/**
 * Refuses an answer from Polar that does not yet show the triggering event.
 * Writing it would leave the org on old state with no later event to correct
 * it; throwing makes Polar redeliver.
 */
function assertReflectsTrigger(subscriptions: Subscription[], trigger: ReconcileTrigger): void {
  const subject = subscriptions.find((one) => one.id === trigger.subscriptionId);
  if (!subject) {
    throw new Error(
      `Polar does not list subscription ${trigger.subscriptionId} for org ${trigger.orgId}`
    );
  }
  const listedAt = subject.modifiedAt ?? subject.createdAt;
  if (trigger.modifiedAt && listedAt < trigger.modifiedAt) {
    throw new Error(`Polar still lists an older state of subscription ${trigger.subscriptionId}`);
  }
}

/**
 * Sets the org's plan, seats and status from its current subscriptions at
 * Polar. Throws when Polar cannot answer.
 *
 * Two webhooks for one org can run at once, and the one that asked Polar first
 * may write last. The row version (`xmin`, which every update changes) is read
 * before asking Polar and must be unchanged at the write; otherwise Polar is
 * asked again. The neon-http driver has no transaction to hold across the call.
 */
export async function reconcileOrgSubscription(trigger: ReconcileTrigger): Promise<void> {
  const { orgId } = trigger;
  const rowVersion = sql<string>`${organizations}.xmin::text`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const [org] = await db
      .select({ plan: organizations.plan, version: rowVersion })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (!org) {
      // A redelivery cannot bring the org back, so this is not an error to
      // answer 5xx for. Someone may still be paying, hence the log.
      console.error(
        `[billing] subscription ${trigger.subscriptionId} belongs to unknown org ${orgId} — not applied`
      );
      return;
    }

    const subscriptions = await listOrgSubscriptions(orgId);
    assertReflectsTrigger(subscriptions, trigger);
    const current = selectCurrentSubscription(subscriptions);
    if (!current) throw new Error(`Polar lists no subscription for org ${orgId}`);

    const written = await db
      .update(organizations)
      .set({
        ...planUpdate(org.plan, current),
        polar_customer_id: current.customerId,
        polar_subscription_id: current.id,
        subscription_status: orgSubscriptionStatus(current),
        current_period_end: current.currentPeriodEnd,
      })
      .where(and(eq(organizations.id, orgId), eq(rowVersion, org.version)))
      .returning({ id: organizations.id });
    if (written.length > 0) return;
  }

  throw new Error(`Org ${orgId} kept changing while its subscription was being reconciled`);
}
