/**
 * What the chat says about messages that waited behind a turn when the session
 * ended: it shows them as sent, but the agent never got them. A count, not the
 * text: what is queued carries the agent's own context too.
 */
export function undeliveredMessagesNotice(count: number): string {
  return `Messages sent during this turn that the agent never got: ${count}. Send them again.`;
}
