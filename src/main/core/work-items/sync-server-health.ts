import { readServerHealth } from '@main/core/app/desktop-compatibility';
import { log } from '@main/lib/logger';
import { cloudApiBase } from './cloud-work-items-client';

const HEALTH_TIMEOUT_MS = 3_000;

/**
 * Whether the sync server answers at all right now: what tells a request that
 * is at fault itself from a server, or a network, that is down for everyone.
 */
export async function syncServerAnswers(): Promise<boolean> {
  const reading = await readServerHealth(cloudApiBase(), HEALTH_TIMEOUT_MS);
  if ('health' in reading) return true;
  log.warn('[sync-queue] the sync server does not answer', { reason: reading.reason });
  return false;
}
