import type { TranscriptItem } from './transcript-rows';

/** The agent that wrote a row; null for a person's message, an event or a divider. */
function agentOf(item: TranscriptItem): string | null {
  if (item.type === 'turn') return item.turn.agentName;
  if (item.type === 'message' && item.entry.kind === 'message' && item.entry.sender === 'agent') {
    return item.entry.name;
  }
  return null;
}

/**
 * The rows, by index into `items`, that say which agent wrote them: where a
 * chat holds more than one agent, each row whose agent is not the one that
 * wrote last. With one agent there is nothing to tell apart, so no row is
 * named. What people write in between does not change the speaker.
 */
export function findAgentBylines(items: readonly TranscriptItem[]): ReadonlyMap<number, string> {
  const bylines = new Map<number, string>();
  let speaker: string | null = null;
  items.forEach((item, index) => {
    const agent = agentOf(item);
    if (agent === null || agent === speaker) return;
    bylines.set(index, agent);
    speaker = agent;
  });
  // A single entry is where the chat's only agent starts.
  return bylines.size > 1 ? bylines : new Map();
}
