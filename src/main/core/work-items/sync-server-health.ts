import { log } from '@main/lib/logger';
import { cloudApiBase } from './cloud-work-items-client';

const HEALTH_TIMEOUT_MS = 3_000;

/**
 * Whether the sync server answers at all right now: what tells a request that
 * is at fault itself from a server, or a network, that is down for everyone.
 */
export async function syncServerAnswers(): Promise<boolean> {
  try {
    const response = await fetch(`${cloudApiBase()}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok;
  } catch (error) {
    log.warn('[sync-queue] the sync server does not answer', { error: String(error) });
    return false;
  }
}
