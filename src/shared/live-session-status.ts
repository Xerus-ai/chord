export interface LiveSessionRef {
  sessionId: string;
  workItemId: string;
  worktreeId: string;
}

/** `agentSessions.getLiveStatus`: what main's live sessions are doing, read at one moment. */
export interface LiveStatusSnapshot {
  /** Chats an agent is working in. */
  running: LiveSessionRef[];
  /** Sessions with an unanswered permission, question or plan card, or hook prompt. */
  pendingInput: LiveSessionRef[];
  /** Terminal sessions still alive: whether their agent works, only its hooks tell. */
  liveTerminalIds: string[];
}
