import type { Subscription$Outbound } from '@polar-sh/sdk/models/components/subscription.js';

/**
 * TEST-ONLY stand-in for Polar's REST API, at the transport: requests to
 * api.polar.sh are answered here in Polar's wire format, everything else goes
 * to the real network. The SDK client, its request encoding, pagination and
 * response validation run exactly as in production. The metadata filter and
 * paging are honoured as Polar does, so a wrong query shows up as a wrong
 * result.
 */

const POLAR_HOST = 'api.polar.sh';
const CREATED = '2026-01-01T00:00:00.000Z';

export interface PolarSubscriptionState {
  id: string;
  orgId: string;
  customerId?: string;
  status?: string;
  seats?: number | null;
  createdAt?: string;
  modifiedAt?: string | null;
  currentPeriodEnd?: string;
  cancelAtPeriodEnd?: boolean;
}

/** One subscription as Polar sends it, in API responses and webhook payloads alike. */
export function wireSubscription(state: PolarSubscriptionState): Subscription$Outbound {
  const customerId = state.customerId ?? 'cus_1';
  return {
    id: state.id,
    created_at: state.createdAt ?? CREATED,
    modified_at: state.modifiedAt ?? null,
    amount: 1000,
    currency: 'usd',
    recurring_interval: 'month',
    recurring_interval_count: 1,
    status: state.status ?? 'active',
    current_period_start: CREATED,
    current_period_end: state.currentPeriodEnd ?? '2026-02-01T00:00:00.000Z',
    current_meter_period_start: null,
    current_meter_period_end: null,
    trial_start: null,
    trial_end: null,
    cancel_at_period_end: state.cancelAtPeriodEnd ?? false,
    canceled_at: null,
    started_at: CREATED,
    ends_at: null,
    ended_at: null,
    pause_at_period_end: false,
    paused_at: null,
    resumes_at: null,
    customer_id: customerId,
    product_id: 'prod_pro',
    discount_id: null,
    checkout_id: null,
    seats: state.seats === undefined ? 10 : state.seats,
    customer_cancellation_reason: null,
    customer_cancellation_comment: null,
    metadata: { org_id: state.orgId, user_id: 'user_1' },
    customer: {
      id: customerId,
      created_at: CREATED,
      modified_at: null,
      metadata: {},
      email: 'billing@example.com',
      email_verified: true,
      type: 'individual',
      name: null,
      billing_name: null,
      billing_address: null,
      tax_id: null,
      organization_id: 'polar_org',
      deleted_at: null,
      avatar_url: null,
    },
    product: {
      id: 'prod_pro',
      created_at: CREATED,
      modified_at: null,
      trial_interval: null,
      trial_interval_count: null,
      name: 'Pro',
      description: null,
      visibility: 'public',
      recurring_interval: 'month',
      recurring_interval_count: 1,
      meter_interval: null,
      meter_interval_count: null,
      is_recurring: true,
      is_archived: false,
      organization_id: 'polar_org',
      metadata: {},
      prices: [],
      benefits: [],
      medias: [],
      attached_custom_fields: [],
    },
    discount: null,
    prices: [],
    meters: [],
    pending_update: null,
  };
}

export class PolarApiStandIn {
  private readonly subscriptions = new Map<string, PolarSubscriptionState>();
  private realFetch: typeof fetch | null = null;
  /** When set, every request is answered with this HTTP status. */
  failWith: number | null = null;
  /** Holds the next response after its body is computed: a slow answer carrying old state. */
  private holdNext: { reached: () => void; released: Promise<void> } | null = null;

  set(state: PolarSubscriptionState): void {
    this.subscriptions.set(state.id, { ...this.subscriptions.get(state.id), ...state });
  }

  get(id: string): PolarSubscriptionState {
    const state = this.subscriptions.get(id);
    if (!state) throw new Error(`No subscription ${id} in the Polar stand-in`);
    return state;
  }

  reset(): void {
    this.subscriptions.clear();
    this.failWith = null;
    this.holdNext = null;
  }

  holdNextResponse(): { reached: Promise<void>; release: () => void } {
    let reached = () => {};
    let release = () => {};
    const reachedPromise = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    this.holdNext = { reached, released };
    return { reached: reachedPromise, release };
  }

  install(): void {
    const realFetch = globalThis.fetch;
    this.realFetch = realFetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.host === POLAR_HOST ? this.answer(url) : realFetch(input, init);
    };
  }

  uninstall(): void {
    if (this.realFetch) globalThis.fetch = this.realFetch;
    this.realFetch = null;
  }

  private async answer(url: URL): Promise<Response> {
    if (this.failWith !== null) {
      return Response.json({ error: 'stand-in failure' }, { status: this.failWith });
    }
    if (url.pathname !== '/v1/subscriptions/') {
      throw new Error(`The Polar stand-in does not serve ${url.pathname}`);
    }
    const orgId = url.searchParams.get('metadata[org_id]');
    const limit = Number(url.searchParams.get('limit') ?? 10);
    const page = Number(url.searchParams.get('page') ?? 1);
    const matching = [...this.subscriptions.values()].filter(
      (one) => orgId === null || one.orgId === orgId
    );
    const response = Response.json({
      items: matching.slice((page - 1) * limit, page * limit).map(wireSubscription),
      pagination: { total_count: matching.length, max_page: Math.ceil(matching.length / limit) },
    });
    const hold = this.holdNext;
    if (hold) {
      this.holdNext = null;
      hold.reached();
      await hold.released;
    }
    return response;
  }
}
