/** What a session row in the Work item map shows beyond its own columns. */
export interface SessionRowSummary {
  sessionId: string;
  /** Every message attributed to this session, agent turns included. */
  messageCount: number;
  /** The most recent message with text, or null when nothing has been said. */
  preview: string | null;
}
