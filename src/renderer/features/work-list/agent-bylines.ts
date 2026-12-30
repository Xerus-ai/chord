import type { TranscriptItem } from './transcript-rows';

/**
 * What a row says when nobody recorded its agent: the name older apps stored
 * for every agent, and the stand-in for a row stored with none. Such a row may
 * be any agent's, so it is no evidence of a second one.
 */
const UNKNOWN_AGENT_NAMES: ReadonlySet<string> = new Set(['Chord Agent', 'Agent']);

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
 * chat holds more than one known agent, each row whose agent is not the one
 * that wrote last. With one agent there is nothing to tell apart, so no row is
 * named. What people write in between does not change the speaker.
 */
export function findAgentBylines(items: readonly TranscriptItem[]): ReadonlyMap<number, string> {
  const bylines = new Map<number, string>();
  const known = new Set<string>();
  let speaker: string | null = null;
  items.forEach((item, index) => {
    const agent = agentOf(item);
    if (agent === null || agent === speaker) return;
    bylines.set(index, agent);
    if (!UNKNOWN_AGENT_NAMES.has(agent)) known.add(agent);
    speaker = agent;
  });
  return known.size > 1 ? bylines : new Map();
}
