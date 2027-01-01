import { ServerTrafficPausedError } from '@main/core/app/server-traffic';

/**
 * What a throw out of a sync-queue send means for its row. A thrown error is
 * this row's fault unless its type says otherwise: a row put back with no
 * backoff for a fault of its own is the oldest eligible one again next cycle,
 * and blocks every row behind it forever (devstation-tv8n.34).
 */

/**
 * The row can never succeed as it is: an unsupported operation, a payload the
 * client itself produced wrong, or a server reply the client cannot read. The
 * drain fails it at once, where the user sees it.
 */
export class NonRetryableSyncError extends Error {}

/**
 * No request was made, for a reason that is not the row's: signed out, the
 * stored session unreadable, no usable server address, no organization yet.
 */
export class RequestNotSentError extends Error {}

/** What fetch throws, as a TypeError, for a connection lost before the reply or during its body. */
const LOST_CONNECTION_MESSAGES = new Set(['fetch failed', 'terminated']);

/** The codes Node's decoders give a body they cannot read: gzip and deflate, brotli, zstd. */
const UNDECODABLE_BODY_CODE = /^(Z_|ERR__|ZSTD_)/;

/**
 * True when fetch blames the reply, not the connection, in the same words: a
 * body it could not decompress, or a redirect loop. Only the cause tells.
 */
function isUnusableReply(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  if (cause.message === 'redirect count exceeded') return true;
  const { code } = cause as NodeJS.ErrnoException;
  return code !== undefined && UNDECODABLE_BODY_CODE.test(code);
}

/** True when no request was made, so the error says nothing about the row or the server. */
export function isNotSentError(error: unknown): boolean {
  return error instanceof RequestNotSentError || error instanceof ServerTrafficPausedError;
}

/** True when a request was made and no reply came: a lost connection, or none in time. */
export function isNoReplyError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return true;
  return (
    error instanceof TypeError &&
    LOST_CONNECTION_MESSAGES.has(error.message) &&
    !isUnusableReply(error.cause)
  );
}
