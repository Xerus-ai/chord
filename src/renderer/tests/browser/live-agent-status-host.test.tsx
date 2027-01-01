/**
 * Live agent status while no sidebar is on screen (devstation-tv8n.215), as in Settings. The bug
 * this catches: only the sidebar and the dashboard listened, so an agent that stopped while
 * neither was mounted kept its tab's working dot.
 *
 * Only the preload bridge is supplied: main's answers, and the channels main emits on.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { mount, unmountAll } from './mount';

const LIVE = { sessionId: 's-1', workItemId: 'wi-1', worktreeId: 'wt-1' };
const NOTHING_LIVE = { running: [], pendingInput: [], liveTerminalIds: [] };

let liveStatus: unknown = NOTHING_LIVE;
const listeners = new Map<string, (data: unknown) => void>();

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'workItems.getAll') {
        // Done, so the sidebar's Status view would not have followed it.
        return { success: true, data: { items: [{ id: 'wi-1', status: 'done' }] } };
      }
      if (channel === 'agentSessions.getLiveStatus') return { success: true, data: liveStatus };
      if (channel === 'worktrees.list') return { success: true, data: { worktrees: [] } };
      throw new Error(`the host asked the main process for ${channel}`);
    },
    eventSend: () => {},
    eventOn: (channel: string, cb: (data: unknown) => void) => {
      listeners.set(channel, cb);
      return () => listeners.delete(channel);
    },
  },
});

const { LiveAgentStatusHost } = await import(
  '@renderer/features/app-sidebar/live-agent-status-host'
);
const { useSessionTabDescriptor } = await import(
  '@renderer/features/work-list/session-tab-descriptor'
);

function TabStatus() {
  const descriptor = useSessionTabDescriptor({
    id: 's-1',
    workItemId: 'wi-1',
    kind: 'chat',
    title: 'Fix the login form',
    agentProviderId: 'claude',
    worktreeId: 'wt-1',
    status: 'active',
  });
  return <output>{descriptor.statusBucket}</output>;
}

afterEach(() => {
  unmountAll();
  liveStatus = NOTHING_LIVE;
});

function mountWithoutSidebar(): HTMLElement {
  return mount(
    <>
      <LiveAgentStatusHost />
      <TabStatus />
    </>
  );
}

it('turns the tab idle when the agent process ends with no sidebar mounted', async () => {
  liveStatus = { ...NOTHING_LIVE, running: [LIVE] };
  const page = mountWithoutSidebar();
  await vi.waitFor(() => expect(page.textContent).toBe('working'));

  liveStatus = NOTHING_LIVE;
  listeners.get('agent:sessions-changed.wi-1')!({ workItemId: 'wi-1' });
  await vi.waitFor(() => expect(page.textContent).toBe('idle'));
});

it('drops what an earlier mount knew once main answers the next one', async () => {
  liveStatus = { ...NOTHING_LIVE, running: [LIVE], pendingInput: [LIVE] };
  const before = mountWithoutSidebar();
  await vi.waitFor(() => expect(before.textContent).toBe('needs_input'));
  unmountAll();

  liveStatus = NOTHING_LIVE;
  const after = mountWithoutSidebar();
  await vi.waitFor(() => expect(after.textContent).toBe('idle'));
});
