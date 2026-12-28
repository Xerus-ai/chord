import type { Request, Response } from 'express';
import { Webhook, WebhookVerificationError } from 'standardwebhooks';
import { db } from '../db/client.js';
import { polarWebhookEvents } from '../db/schema-platform.js';
import { reconcileOrgSubscription, type ReconcileTrigger } from './reconcile-subscription.js';

// When express.raw() is mounted on the webhook path (and mounted BEFORE the
// global express.json — see server.ts), req.body is a Buffer. The other
// shapes defend against a parser-ordering regression rather than silently
// failing signature verification.
function extractRawBody(req: Request): string {
  if (Buffer.isBuffer(req.body)) {
    return req.body.toString('utf-8');
  }
  if (typeof req.body === 'string') {
    return req.body;
  }
  if (typeof req.body === 'object' && req.body !== null) {
    return JSON.stringify(req.body);
  }
  throw new Error('Unable to extract raw body from Polar webhook request');
}

function verifySignature(rawBody: string, req: Request, secret: string): Record<string, unknown> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers[key] = value;
  }
  // standardwebhooks expects a base64 secret; Polar stores it as plain UTF-8
  // (same re-encode @polar-sh/sdk/webhooks does internally). Skipping this
  // makes every verification fail with a signature mismatch.
  const webhook = new Webhook(Buffer.from(secret, 'utf-8').toString('base64'));
  return webhook.verify(rawBody, headers) as Record<string, unknown>;
}

// Raw Polar webhook payloads are snake_case JSON (they do not pass through
// the SDK's camelCase mapping). org_id comes from the checkout metadata that
// createProCheckoutSession attached — it is the only link back to a Chord org.
function extractTrigger(payload: Record<string, unknown>): ReconcileTrigger | null {
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const metadata = (data.metadata ?? {}) as Record<string, unknown>;
  if (typeof metadata.org_id !== 'string' || !metadata.org_id) return null;
  if (typeof data.id !== 'string') {
    throw new Error(`Polar subscription event for org ${metadata.org_id} has no subscription id`);
  }
  return {
    orgId: metadata.org_id,
    subscriptionId: data.id,
    modifiedAt: extractEventModifiedAt(payload),
  };
}

// The subscription object's own modification time: Polar's answer must be at
// least this new. The webhook-timestamp HEADER is useless for this: it stamps
// the delivery ATTEMPT, not the change.
export function extractEventModifiedAt(payload: Record<string, unknown>): Date | null {
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const raw = data.modified_at ?? data.created_at;
  if (typeof raw !== 'string') return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * The idempotency key. Polar's `webhook-id` header is stable across every
 * delivery attempt of one event, so two deliveries of the same event resolve
 * to the same key and the event is logged once. The payload
 * id is the fallback for a delivery that somehow arrives without the header.
 */
export function resolveEventId(
  headers: Record<string, unknown>,
  payload: Record<string, unknown>
): string | null {
  const raw = headers['webhook-id'] ?? payload.id;
  return typeof raw === 'string' && raw ? raw : null;
}

/**
 * A webhook is only a trigger. A subscription event makes the server read the
 * org's current subscriptions from Polar and set the plan from those, so an
 * event that is late, repeated or about a subscription since replaced cannot
 * write its own outdated state. Every event is logged in polar_webhook_events.
 * Anything that throws here is answered 5xx, and Polar redelivers.
 */
export async function handlePolarWebhook(req: Request, res: Response): Promise<void> {
  const secret = process.env.POLAR_WEBHOOK_SECRET;
  if (!secret) {
    throw new Error('POLAR_WEBHOOK_SECRET is not configured');
  }

  const rawBody = extractRawBody(req);

  let payload: Record<string, unknown>;
  try {
    payload = verifySignature(rawBody, req, secret);
  } catch (err) {
    if (err instanceof WebhookVerificationError) {
      console.warn('[billing] Polar webhook signature verification failed');
      res.status(401).json({ error: 'Invalid webhook signature' });
      return;
    }
    throw err;
  }

  const eventType = typeof payload.type === 'string' ? payload.type : '';
  const eventId = resolveEventId(req.headers, payload);
  if (!eventId) {
    throw new Error(`Missing event id on ${eventType} webhook`);
  }

  const isSubscriptionEvent = eventType.startsWith('subscription.');
  const trigger = isSubscriptionEvent ? extractTrigger(payload) : null;

  // Logged FIRST, so the log also holds the events that never got through. The
  // log only says whether an event is new: a repeated one is reconciled again,
  // because its first delivery may have failed after this insert (neon-http has
  // no transaction to hold across the call to Polar). Reconciling twice is
  // harmless, and resending an event from Polar's dashboard repairs an org.
  const logged = await db
    .insert(polarWebhookEvents)
    .values({
      event_id: eventId,
      event_type: eventType,
      org_id: trigger?.orgId ?? null,
      payload,
    })
    .onConflictDoNothing()
    .returning({ event_id: polarWebhookEvents.event_id });

  if (trigger) {
    try {
      await reconcileOrgSubscription(trigger);
    } catch (err) {
      console.error(
        `[billing] ${eventType} event ${eventId} not applied to org ${trigger.orgId} (subscription ${trigger.subscriptionId})`
      );
      throw err;
    }
  } else if (isSubscriptionEvent) {
    // A subscription with no org_id metadata was not created through Chord's
    // checkout (dashboard-created, or another app sharing the Polar org —
    // which must never happen). No redelivery would change that, but be LOUD:
    // silently dropping billing events is how plans stop activating.
    console.error(`[billing] ${eventType} event ${eventId} has no org_id metadata — skipped`);
  }

  res.status(200).json({ received: true, ...(logged.length === 0 ? { duplicate: true } : {}) });
}
