/**
 * A work item's session rows have one owner (devstation-tv8n.135). The centre
 * strip kept its own copy while the header and the rail polled another, so a
 * session closed or started in one was wrong in the other for up to 5 s.
 *
 * The real hooks run in Chromium on the app's own query client. Only the
 * preload bridge is supplied: `rows` stands for main's table, `announce` for
 * the event main sends after it writes one.
 */
import { onlineManager } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSessionRow } from '@main/db/schema-work-items';
import { mount, unmountAll } from './mount';

type Answer = { success: boolean; data?: unknown; error?: unknown };

const rows = new Map<string, AgentSessionRow[]>();
const reads: string[] = [];
const listeners = new Map<string, (data: unknown) => void>();
let readAnswer: ((workItemId: string) => Promise<Answer>) | null = null;
let markDone: (sessionId: string) => Promise<Answer>;

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, arg: string) => {
      if (channel === 'agentSessions.getAll') {
        reads.push(arg);
        if (readAnswer) return readAnswer(arg);
        return { success: true, data: { sessions: structuredClone(rows.get(arg) ?? []) } };
      }
      if (channel === 'agentSessions.markDone') return markDone(arg);
      if (channel === 'worktrees.list') {
        return { success: true, data: { worktrees: [{ id: 'lane', isPrimary: true }] } };
      }
      throw new Error(`the session rows asked the main process for ${channel}`);
    },
    eventSend: () => {},
    eventOn: (channel: string, cb: (data: unknown) => void) => {
      listeners.set(channel, cb);
      return () => listeners.delete(channel);
    },
    getPathForFile: () => '',
  },
});

const { useAgentSessions, wireAgentSessionsInvalidation } = await import(
  '@renderer/lib/hooks/use-agent-sessions'
);
const { useWorkItemSessions } = await import('@renderer/features/work-list/use-work-item-sessions');
const { openCenterTab, selectOpenCenterTabs, useCenterTabsStore } = await import(
  '@renderer/features/work-list/center-tabs-store'
);
const { getFocusedPane } = await import('@renderer/features/work-list/center-layout');
const { queryClient } = await import('@renderer/lib/query-client');

wireAgentSessionsInvalidation();

const row = (id: string, workItemId: string, status = 'active'): AgentSessionRow =>
  ({
    id,
    workItemId,
    kind: 'terminal',
    status,
    worktreeId: 'lane',
    title: id,
    createdAt: 1,
    lastActiveAt: 1,
  }) as AgentSessionRow;

/** Main wrote `workItemId`'s rows, then said so. */
function announce(workItemId: string): void {
  listeners.get('agent:sessions-changed')?.({ workItemId });
}

/** A rail or header: reads the rows, does nothing else. */
function Reader({ workItemId, name }: { workItemId: string; name: string }) {
  const { data, error } = useAgentSessions(workItemId);
  return (
    <p data-testid={name}>
      {error ? `error: ${error.message}` : data?.map((s) => `${s.id}:${s.status}`).join(' ')}
    </p>
  );
}

/** The centre strip: its rows, its open tabs, and Close on each. */
function Strip({ workItemId }: { workItemId: string }) {
  const { sessions, unread, closeSession } = useWorkItemSessions(workItemId);
  const tabs = useCenterTabsStore((store) => selectOpenCenterTabs(store, workItemId));
  return (
    <>
      <p data-testid="strip">
        {unread?.label ?? sessions.map((s) => `${s.id}:${s.status}`).join(' ')}
      </p>
      <p data-testid="tabs">
        {tabs?.map((tab) => (tab.kind === 'session' ? tab.sessionId : tab.kind)).join(' ')}
      </p>
      {sessions.map((s) => (
        <button key={s.id} type="button" onClick={() => closeSession(s.id)}>
          {`Close ${s.id}`}
        </button>
      ))}
    </>
  );
}

const text = (view: HTMLElement, id: string) =>
  view.querySelector(`[data-testid="${id}"]`)?.textContent;

function close(view: HTMLElement, sessionId: string): void {
  const button = [...view.querySelectorAll('button')].find(
    (b) => b.textContent === `Close ${sessionId}`
  );
  if (!button) throw new Error(`no Close for ${sessionId}`);
  flushSync(() => button.click());
}

const activeTab = (workItemId: string) =>
  getFocusedPane(useCenterTabsStore.getState().layouts[workItemId]).active;

/** Long enough for an answered read to reach the page. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeEach(() => {
  rows.set('wi-1', [row('s-1', 'wi-1'), row('s-2', 'wi-1')]);
  rows.set('wi-2', [row('s-9', 'wi-2')]);
  markDone = async (sessionId) => {
    const all = rows.get('wi-1') ?? [];
    rows.set(
      'wi-1',
      all.map((r) => (r.id === sessionId ? { ...r, status: 'done' } : r))
    );
    announce('wi-1');
    return { success: true, data: { session: rows.get('wi-1')?.find((r) => r.id === sessionId) } };
  };
});

afterEach(() => {
  unmountAll();
  queryClient.clear();
  useCenterTabsStore.setState({ layouts: {} });
  queryClient.setDefaultOptions({});
  onlineManager.setOnline(true);
  readAnswer = null;
  reads.length = 0;
});

describe('the rows follow what main announces', () => {
  it('reads a changed work item once for all its readers, and no other item', async () => {
    const view = mount(
      <>
        <Reader workItemId="wi-1" name="header" />
        <Reader workItemId="wi-1" name="rail" />
        <Reader workItemId="wi-2" name="other" />
      </>,
      queryClient
    );
    await vi.waitFor(() => expect(text(view, 'other')).toBe('s-9:active'));
    expect([...reads].sort()).toEqual(['wi-1', 'wi-2']);
    reads.length = 0;

    rows.set('wi-1', [...(rows.get('wi-1') ?? []), row('s-3', 'wi-1')]);
    announce('wi-1');

    await vi.waitFor(() => expect(text(view, 'rail')).toBe('s-1:active s-2:active s-3:active'));
    expect(text(view, 'header')).toBe('s-1:active s-2:active s-3:active');
    expect(reads).toEqual(['wi-1']);
  });

  it('reads again when a change is announced during the first read', async () => {
    let answer = () => {};
    readAnswer = (workItemId) => {
      const found = structuredClone(rows.get(workItemId));
      readAnswer = null;
      return new Promise((resolve) => {
        answer = () => resolve({ success: true, data: { sessions: found } });
      });
    };
    const view = mount(<Reader workItemId="wi-1" name="rail" />, queryClient);
    await vi.waitFor(() => expect(reads).toEqual(['wi-1']));

    rows.set('wi-1', [...(rows.get('wi-1') ?? []), row('s-3', 'wi-1')]);
    announce('wi-1');
    answer();

    await vi.waitFor(() => expect(text(view, 'rail')).toBe('s-1:active s-2:active s-3:active'));
  });

  it('reports a failed read instead of an empty work item', async () => {
    queryClient.setDefaultOptions({ queries: { retry: false } });
    readAnswer = async () => ({ success: false, error: { type: 'database_locked' } });

    const view = mount(
      <>
        <Strip workItemId="wi-1" />
        <Reader workItemId="wi-1" name="rail" />
      </>,
      queryClient
    );

    await vi.waitFor(() => expect(text(view, 'rail')).toMatch(/^error: ./));
    expect(text(view, 'strip')).toMatch(/^Couldn't read this work item's sessions: ./);
  });

  it('loads the rows, and sends a close, while the machine is offline', async () => {
    onlineManager.setOnline(false);
    const view = mount(<Strip workItemId="wi-1" />, queryClient);
    await vi.waitFor(() => expect(text(view, 'strip')).toBe('s-1:active s-2:active'));

    close(view, 's-1');

    await vi.waitFor(() => expect(rows.get('wi-1')?.[0].status).toBe('done'));
  });
});

describe('closing a session', () => {
  const both = (
    <>
      <Strip workItemId="wi-1" />
      <Reader workItemId="wi-1" name="rail" />
      <Toaster />
    </>
  );

  it('ends it on every reader at once, whatever a read answers before main is done', async () => {
    const finish = markDone;
    let release = () => {};
    markDone = (sessionId) =>
      new Promise((resolve) => {
        release = () => resolve(finish(sessionId));
      });
    const view = mount(both, queryClient);
    await vi.waitFor(() => expect(text(view, 'tabs')).toBe('s-1 s-2'));

    close(view, 's-1');
    await vi.waitFor(() => expect(text(view, 'rail')).toBe('s-1:done s-2:active'));
    expect(text(view, 'tabs')).toBe('s-2');

    // Another session of the item changed while this one's process is still ending.
    announce('wi-1');
    await settle();
    expect(text(view, 'rail')).toBe('s-1:done s-2:active');
    expect(text(view, 'strip')).toBe('s-1:done s-2:active');
    expect(text(view, 'tabs')).toBe('s-2');

    release();
    await settle();
    expect(rows.get('wi-1')?.[0].status).toBe('done');
    expect(text(view, 'rail')).toBe('s-1:done s-2:active');
    expect(text(view, 'tabs')).toBe('s-2');
  });

  it('keeps it ended until the rows are read again', async () => {
    const view = mount(both, queryClient);
    await vi.waitFor(() => expect(text(view, 'rail')).toBe('s-1:active s-2:active'));
    // Main ended it; the read that would show so has not answered yet.
    readAnswer = () => new Promise(() => {});
    markDone = async () => ({
      success: true,
      data: { session: row('s-1', 'wi-1', 'done') },
    });

    close(view, 's-1');
    await settle();

    expect(text(view, 'rail')).toBe('s-1:done s-2:active');
  });

  it('brings the session and its tab back when it could not be ended, and says so', async () => {
    markDone = async () => {
      throw new Error('the agent did not stop');
    };
    const view = mount(both, queryClient);
    await vi.waitFor(() => expect(text(view, 'tabs')).toBe('s-1 s-2'));

    close(view, 's-1');

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Could not end the session')
    );
    await vi.waitFor(() => expect(text(view, 'rail')).toBe('s-1:active s-2:active'));
    await vi.waitFor(() => expect(text(view, 'tabs')?.split(' ').sort()).toEqual(['s-1', 's-2']));
  });

  it('brings back the tab of an idle chat, which no row change would reopen', async () => {
    rows.set('wi-1', [{ ...row('s-1', 'wi-1', 'suspended'), kind: 'chat' }, row('s-2', 'wi-1')]);
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-1' });
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-2' });
    markDone = async () => {
      throw new Error('the agent did not stop');
    };
    const view = mount(both, queryClient);
    await vi.waitFor(() => expect(text(view, 'rail')).toBe('s-1:suspended s-2:active'));
    const inFront = activeTab('wi-1');

    close(view, 's-1');
    expect(text(view, 'tabs')).toBe('s-2');

    await vi.waitFor(() => expect(text(view, 'tabs')?.split(' ').sort()).toEqual(['s-1', 's-2']));
    // The user has moved on: a terminal put in front would take what they type.
    expect(activeTab('wi-1')).toEqual(inFront);
  });
});

describe('the tabs that follow the rows', () => {
  it('keep one opened for a session started since the rows were last read', async () => {
    const first = mount(<Strip workItemId="wi-1" />, queryClient);
    await vi.waitFor(() => expect(text(first, 'tabs')).toBe('s-1 s-2'));
    unmountAll();
    // The sidebar starts a terminal in a lane, opens its tab, then the item.
    rows.set('wi-1', [...(rows.get('wi-1') ?? []), row('s-3', 'wi-1')]);
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-3' });
    let answer = () => {};
    readAnswer = (workItemId) =>
      new Promise((resolve) => {
        answer = () =>
          resolve({ success: true, data: { sessions: structuredClone(rows.get(workItemId)) } });
      });

    const view = mount(<Strip workItemId="wi-1" />, queryClient);
    await settle();
    expect(text(view, 'tabs')).toBe('s-1 s-2 s-3');

    answer();
    await settle();
    expect(text(view, 'strip')).toBe('s-1:active s-2:active s-3:active');
    expect(text(view, 'tabs')).toBe('s-1 s-2 s-3');
  });

  it('keep it when that read fails, as the rows are then still the old ones', async () => {
    const first = mount(<Strip workItemId="wi-1" />, queryClient);
    await vi.waitFor(() => expect(text(first, 'tabs')).toBe('s-1 s-2'));
    unmountAll();
    openCenterTab('wi-1', { kind: 'session', sessionId: 's-3' });
    queryClient.setDefaultOptions({ queries: { retry: false } });
    readAnswer = async () => {
      throw new Error('database is locked');
    };

    const view = mount(<Strip workItemId="wi-1" />, queryClient);
    await vi.waitFor(() => expect(text(view, 'strip')).toContain('database is locked'));

    await settle();
    expect(text(view, 'tabs')).toBe('s-1 s-2 s-3');
  });
});
