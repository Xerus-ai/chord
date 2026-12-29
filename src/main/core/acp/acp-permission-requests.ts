import { randomUUID } from 'node:crypto';
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { AcpPermissionOption, AcpPermissionRequest } from '@shared/acp-types';

interface ParkedRequest {
  options: AcpPermissionOption[];
  settle: (response: RequestPermissionResponse) => void;
}

/**
 * One ACP session's permission requests that wait for the user. The agent's
 * `session/request_permission` stays open until the request is answered or
 * withdrawn; nothing here ever answers on the user's behalf.
 */
export class AcpPermissionRequests {
  private readonly parked = new Map<string, ParkedRequest>();

  constructor(
    private readonly onRequest: (request: AcpPermissionRequest) => void,
    /** A request ended without an answer, so its card can no longer be answered. */
    private readonly onWithdrawn: (requestId: string) => void
  ) {}

  /**
   * Shows the request to the user and resolves with what they picked.
   * `signal` aborts when the agent takes the request back or its connection
   * closes.
   */
  park(
    { toolCall, options }: RequestPermissionRequest,
    signal: AbortSignal
  ): Promise<RequestPermissionResponse> {
    if (options.length === 0) {
      throw new Error('The agent asked for permission without offering an option');
    }
    // Chord's own id: the agent's request ids start over in every session.
    const requestId = randomUUID();
    const answer = new Promise<RequestPermissionResponse>((settle) => {
      this.parked.set(requestId, { options, settle });
    });
    try {
      this.onRequest({
        requestId,
        name: toolCall.title ?? toolCall.kind ?? 'Tool call',
        kind: toolCall.kind ?? 'other',
        title: toolCall.title ?? undefined,
        input: toInputRecord(toolCall.rawInput),
        options,
      });
    } catch (error) {
      this.parked.delete(requestId);
      throw error;
    }
    if (signal.aborted) this.withdraw(requestId);
    else signal.addEventListener('abort', () => this.withdraw(requestId), { once: true });
    return answer;
  }

  isWaiting(requestId: string): boolean {
    return this.parked.has(requestId);
  }

  /** Answers a waiting request; throws for one that is not waiting, or an option it did not offer. */
  answer(requestId: string, optionId: string): void {
    const request = this.parked.get(requestId);
    if (!request) throw new Error(`Permission request ${requestId} is not waiting for an answer`);
    if (!request.options.some((option) => option.optionId === optionId)) {
      throw new Error(`Permission request ${requestId} does not offer option ${optionId}`);
    }
    this.parked.delete(requestId);
    request.settle({ outcome: { outcome: 'selected', optionId } });
  }

  /** Ends every waiting request as cancelled: the turn or the session is over. */
  withdrawAll(): void {
    for (const requestId of [...this.parked.keys()]) this.withdraw(requestId);
  }

  private withdraw(requestId: string): void {
    const request = this.parked.get(requestId);
    if (!request) return;
    this.parked.delete(requestId);
    request.settle({ outcome: { outcome: 'cancelled' } });
    this.onWithdrawn(requestId);
  }
}

/** The tool's input as fields; agents may send any JSON value, or none. */
function toInputRecord(rawInput: unknown): Record<string, unknown> {
  if (rawInput === undefined || rawInput === null) return {};
  if (typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    return rawInput as Record<string, unknown>;
  }
  return { input: rawInput };
}
