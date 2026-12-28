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
  private closing = false;

  constructor(
    private readonly connection: AcpSDKClient,
    private readonly controls: AcpLiveControls,
    private readonly bridge: AgentEventBridge,
    private readonly workItemId: string
  ) {}

  sendMessage(text: string): void {
    this.lastTurn = this.lastTurn
      .then(() => this.runTurn(text))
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
    this.closing = true;
    return this.connection.stop();
  }

  private async runTurn(text: string): Promise<void> {
    if (this.closing) return;
    try {
      const usage = await this.connection.sendPrompt(text);
      if (usage) this.bridge.recordUsage(usage);
    } catch (error) {
      // Closing the session ends its running prompt; that is not a failure to show.
      if (this.closing) return;
      this.bridge.handleError(
        this.workItemId,
        error instanceof Error ? error : new Error(String(error))
      );
    }
    this.connection.withdrawPermissions();
    this.bridge.completeTurn(this.workItemId);
  }
}
