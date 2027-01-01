import { useEffect, useRef } from 'react';
import { useWorkItems } from '@renderer/lib/hooks/use-work-items';
import { events, rpc } from '@renderer/lib/ipc';
import { createLiveAgentStatusFeed, type LiveAgentStatusFeed } from './live-agent-status-feed';

/**
 * Feeds the live agent status store for as long as the signed-in app is up:
 * every local work item, whatever view, rail or filter is on screen. Renders
 * nothing; its own component, so the shell does not re-render with the items.
 */
export function LiveAgentStatusHost() {
  const { items } = useWorkItems();
  const feed = useRef<LiveAgentStatusFeed | null>(null);

  useEffect(() => {
    const created = createLiveAgentStatusFeed({
      events,
      readSnapshot: async () => (await rpc.agentSessions.getLiveStatus()).data,
    });
    feed.current = created;
    return () => created.dispose();
  }, []);

  useEffect(() => {
    feed.current?.watch(items.map((item) => item.id));
  }, [items]);

  return null;
}
