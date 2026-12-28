import type { CatalogSelection } from '@shared/agent-control-catalog';
import type { ChatSessionHandle } from '@main/core/agent-sessions/chat-handle';
import type { AgentEventBridge } from '@main/core/chat-messages/agent-event-bridge';
import { log } from '@main/lib/logger';
import type { AcpLiveControls } from './acp-live-controls';
import type { AcpSDKClient } from './acp-sdk-client';

/**
 * One chat session on an ACP agent. ACP has no turn events of its own: a turn
 * runs from its `session/prompt` to that request's reply, so the turn is
 * completed here, however the prompt ends. A message sent while a turn runs
 * waits for it to finish.
 */
export class AcpChatSession implements ChatSessionHandle {
  private lastTurn: Promise<void> = Promise.resolve();
  /** Set once the agent is gone or being stopped: no prompt can run any more. */
  private ended = false;
  private turnRunning = false;
  /** Messages sent during a turn, which the agent has not been given yet. */
  private readonly waiting: string[] = [];

  constructor(
    private readonly connection: AcpSDKClient,
    private readonly controls: AcpLiveControls,
    private readonly bridge: AgentEventBridge,
    private readonly workItemId: string
  ) {}

  sendMessage(text: string): void {
    this.waiting.push(text);
    this.lastTurn = this.lastTurn
      .then(() => this.runNextTurn())
      .catch((error: unknown) => {
        log.error('acp: could not complete a turn', {
          workItemId: this.workItemId,
          error: String(error),
        });
      });
  }

  applySelection(resolve: () => Promise<CatalogSelection>): Promise<CatalogSelection> {
    return this.controls.applySelection(resolve);
  }

  setPermissionMode(mode: string): Promise<void> {
    return this.controls.applyPermissionMode(mode);
  }

  interrupt(): Promise<void> {
    return this.connection.cancel();
  }

  respondToPermission(requestId: string, optionId: string): boolean {
    if (!this.connection.isPermissionWaiting(requestId)) return false;
    this.connection.respondToPermission(requestId, optionId);
    return true;
  }

  /** ACP has no request for asking the user a question. */
  respondToQuestion(): boolean {
    return false;
  }

  /** An ACP plan ends its turn; there is nothing parked to settle. */
  respondToPlan(): boolean {
    return false;
  }

  /** Resolves once the agent and what it started in the lane are gone. */
  close(): Promise<void> {
    this.ended = true;
    return this.connection.stop();
  }

  /**
   * The agent is gone: ends the turn it was in, and the chat says so when
   * nobody asked it to stop. Messages that never reached the agent are named
   * as such however it ended, since the chat shows them as sent.
   */
  handleExit(code: number | null): void {
    const died = !this.ended;
    this.ended = true;
    // The bridge reports any other exit code itself.
    if (died && this.turnRunning && (code === 0 || code === null)) {
      this.bridge.handleError(this.workItemId, new Error('The agent stopped during its turn'));
    }
    if (this.waiting.length > 0) {
      // A count, not the text: what is queued carries the agent's own context too.
      this.bridge.handleError(
        this.workItemId,
        new Error(
          `Messages sent during this turn that the agent never got: ${this.waiting.length}. Send them again.`
        )
      );
    }
    this.bridge.handleExit(this.workItemId, code);
  }

  private async runNextTurn(): Promise<void> {
    // `handleExit` has reported what was still waiting.
    if (this.ended) return;
    const text = this.waiting.shift();
    if (text === undefined) throw new Error('No message is waiting for its turn');
    this.turnRunning = true;
    try {
      const usage = await this.connection.sendPrompt(text);
      if (usage) this.bridge.recordUsage(usage);
    } catch (error) {
      // The end of the agent ends its prompt; `handleExit` completes that turn.
      if (this.ended) return;
      this.bridge.handleError(
        this.workItemId,
        error instanceof Error ? error : new Error(String(error))
      );
    } finally {
      this.turnRunning = false;
    }
    this.connection.withdrawPermissions();
    this.bridge.completeTurn(this.workItemId);
  }
}
