/**
 * The sidebar hears that a work item's sessions changed (devstation-tv8n.135).
 * Main sends the event without a topic, and a topic is part of the channel's
 * name, so a listener that asks for one hears nothing and waits for its poll.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { mount, unmountAll } from './mount';

const listeners = new Map<string, Set<(data: unknown) => void>>();
let title = 'before';

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'workItems.getSidebarSummaries') {
        return { success: true, data: { summaries: [{ id: 'wi-1', title }] } };
      }
      if (channel.startsWith('agentSessions.list'))
        return { success: true, data: { sessions: [] } };
      if (channel === 'appSettings.getWithMeta') {
        return { value: { compareBase: 'default' }, defaults: {}, overrides: {} };
      }
      throw new Error(`the sidebar asked the main process for ${channel}`);
    },
    eventSend: () => {},
    eventOn: (channel: string, cb: (data: unknown) => void) => {
      const heard = listeners.get(channel) ?? new Set();
      listeners.set(channel, heard.add(cb));
      return () => heard.delete(cb);
    },
    getPathForFile: () => '',
  },
});

const { useSidebarSummaries } = await import(
  '@renderer/features/app-sidebar/use-sidebar-summaries'
);

function Sidebar() {
  const { summaryMap } = useSidebarSummaries(['wi-1']);
  return <p>{JSON.stringify(summaryMap.get('wi-1'))}</p>;
}

afterEach(unmountAll);

it('reads a work item again as soon as main says its sessions changed', async () => {
  const view = mount(<Sidebar />);
  await vi.waitFor(() => expect(view.textContent).toContain('before'));

  title = 'after';
  listeners.get('agent:sessions-changed')?.forEach((cb) => cb({ workItemId: 'wi-1' }));

  // Its poll is 10 s away.
  await vi.waitFor(() => expect(view.textContent).toContain('after'), 1000);
});
