/**
 * What the centre says while a work item's session rows are missing
 * (devstation-tv8n.135). Its tabs are kept across restarts, so a read that
 * fails or lags leaves tabs with no session behind them, and the pane was
 * blank; with no tabs it said there were no conversations.
 *
 * The real pane and hook run in Chromium; only the preload bridge is supplied.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkItemSource } from '@renderer/features/work-list/work-item-source';
import { mount, unmountAll } from './mount';

let read: () => Promise<unknown>;
let markDone: (sessionId: string) => Promise<unknown>;

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, arg: string) => {
      if (channel === 'agentSessions.getAll') return read();
      if (channel === 'agentSessions.markDone') return markDone(arg);
      if (channel === 'worktrees.list') {
        return { success: true, data: { worktrees: [{ id: 'lane', isPrimary: true }] } };
      }
      throw new Error(`the centre pane asked the main process for ${channel}`);
    },
    eventSend: () => {},
    eventOn: () => () => {},
    getPathForFile: () => '',
  },
});

const { CenterPane } = await import('@renderer/features/work-list/center-pane');
const { getFocusedPane } = await import('@renderer/features/work-list/center-layout');
const { openCenterTab, useCenterLayout, useCenterTabsStore } = await import(
  '@renderer/features/work-list/center-tabs-store'
);
const { PaneHostProvider } = await import('@renderer/features/work-list/pane-host');
const { RetainedBodyHost } = await import('@renderer/features/work-list/retained-body-host');
const { useWorkItemSessions } = await import('@renderer/features/work-list/use-work-item-sessions');
const { resolveWorkItemCapabilities } = await import(
  '@renderer/features/work-list/work-item-access'
);
const { WorkItemSourceProvider } = await import('@renderer/features/work-list/work-item-source');
const { queryClient } = await import('@renderer/lib/query-client');

const source: WorkItemSource = {
  kind: 'local',
  scope: 'work_item',
  workItemId: 'wi-1',
  layoutKey: 'wi-1',
  capabilities: resolveWorkItemCapabilities({
    viewer: 'owner',
    role: 'edit',
    scope: 'work_item',
    approvalPolicy: 'owner',
  }),
};

function Centre() {
  const { sessions, unread, closeSession } = useWorkItemSessions('wi-1');
  const layout = useCenterLayout('wi-1');
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return (
    <WorkItemSourceProvider value={source}>
      <RetainedBodyHost
        layout={layout.layout}
        sessions={{ byId, render: (s) => <p>body {s.id}</p> }}
      >
        <PaneHostProvider
          value={{
            layoutKey: 'wi-1',
            offersDocument: () => true,
            sessions: {
              byId,
              close: closeSession,
              renderLauncher: () => null,
              emptyLabel: 'No conversations',
              unread,
            },
            renderDocument: () => null,
            missingArtifactIds: new Set(),
          }}
        >
          <CenterPane pane={getFocusedPane(layout.layout)} showFocus={false} layout={layout} />
        </PaneHostProvider>
        <button type="button" onClick={() => closeSession('s-1')}>
          close shortcut
        </button>
      </RetainedBodyHost>
    </WorkItemSourceProvider>
  );
}

afterEach(() => {
  unmountAll();
  queryClient.clear();
  queryClient.setDefaultOptions({});
  useCenterTabsStore.setState({ layouts: {} });
});

function press(view: HTMLElement, name: string): void {
  const button = [...view.querySelectorAll('button')].find((b) => b.textContent === name);
  if (!button) throw new Error(`no ${name}`);
  button.click();
}

const readsOneTerminal = async () => ({
  success: true,
  data: { sessions: [{ id: 's-1', kind: 'terminal', status: 'active', worktreeId: 'lane' }] },
});

const failsToRead = async () => {
  throw new Error('database is locked');
};

describe('a centre pane whose session rows are missing', () => {
  it('says the read failed where a restored session tab has nothing to show', async () => {
    queryClient.setDefaultOptions({ queries: { retry: false } });
    read = failsToRead;
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-1' });

    const view = mount(<Centre />, queryClient);

    await vi.waitFor(() =>
      expect(view.textContent).toContain(
        "Couldn't read this work item's sessions: database is locked"
      )
    );
  });

  it('does not say there are no conversations until a read has said so', async () => {
    let answer = () => {};
    read = () =>
      new Promise((resolve) => {
        answer = () => resolve({ success: true, data: { sessions: [] } });
      });

    const view = mount(<Centre />, queryClient);
    await vi.waitFor(() => expect(view.textContent).toContain('Loading conversations'));
    expect(view.textContent).not.toContain('No conversations');

    answer();
    await vi.waitFor(() => expect(view.textContent).toContain('No conversations'));
    expect(view.textContent).not.toContain('Loading');
  });

  it('reads again on Try again, and shows the session', async () => {
    queryClient.setDefaultOptions({ queries: { retry: false } });
    read = failsToRead;
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-1' });
    const view = mount(<Centre />, queryClient);
    await vi.waitFor(() => expect(view.textContent).toContain('database is locked'));

    read = readsOneTerminal;
    press(view, 'Try again');

    await vi.waitFor(() => expect(view.textContent).toContain('body s-1'));
    expect(view.textContent).not.toContain('database is locked');
  });

  it('shows the only session again when closing it failed', async () => {
    read = readsOneTerminal;
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-1' });
    markDone = async () => {
      throw new Error('the agent did not stop');
    };
    const view = mount(<Centre />, queryClient);
    await vi.waitFor(() => expect(view.textContent).toContain('body s-1'));

    press(view, 'close shortcut');
    await new Promise((resolve) => setTimeout(resolve, 100));

    // A tab with no active one beside it is an empty pane.
    const pane = getFocusedPane(useCenterTabsStore.getState().layouts['wi-1']);
    expect(pane).toMatchObject({ tabs: [{ sessionId: 's-1' }], active: { sessionId: 's-1' } });
  });

  it('does not end a session that is not on screen', async () => {
    queryClient.setDefaultOptions({ queries: { retry: false } });
    read = failsToRead;
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-1' });
    const view = mount(<Centre />, queryClient);
    await vi.waitFor(() => expect(view.textContent).toContain('database is locked'));

    const ended: string[] = [];
    markDone = async (sessionId) => {
      ended.push(sessionId);
      return { success: true, data: { session: undefined } };
    };
    press(view, 'close shortcut');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(ended).toEqual([]);
  });
});
