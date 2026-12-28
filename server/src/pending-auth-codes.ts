const CODE_TTL_MS = 5 * 60_000;
const MAX_PENDING_CODES = 10_000;

/**
 * Sign-in codes waiting for the desktop that started the sign-in to poll for
 * them. Anyone can reach the callback that adds one, so the number held is
 * capped; the callback caps their length.
 */
export class PendingAuthCodes {
  private readonly codes = new Map<string, { code: string; expiry: NodeJS.Timeout }>();

  constructor(private readonly maxCodes = MAX_PENDING_CODES) {}

  /** False when it is full; the same sign-in arriving again replaces its own entry. */
  add(state: string, code: string): boolean {
    const held = this.codes.get(state);
    if (!held && this.codes.size >= this.maxCodes) return false;
    if (held) clearTimeout(held.expiry);
    const expiry = setTimeout(() => this.codes.delete(state), CODE_TTL_MS);
    expiry.unref();
    this.codes.set(state, { code, expiry });
    return true;
  }

  /** Hands a code over, once. */
  take(state: string): string | null {
    const held = this.codes.get(state);
    if (!held) return null;
    clearTimeout(held.expiry);
    this.codes.delete(state);
    return held.code;
  }
}
