/**
 * The left rail by keyboard (devstation-tv8n.196), in real Chromium with the real group list.
 * The bugs these catch: a group header, a work item row or a row's actions that only a mouse can
 * reach (no tab stop, or display:none until hover), a row that does not say it is the open one,
 * or unread, and a live session's row that only a click opens (devstation-tv8n.270).
 *
 * Only the preload bridge is supplied: every call the rail's queries make is answered as main
 * answers for a repository with no Solo and no archived lanes, on the dark theme.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import '@renderer/index.css';
import type { SidebarLiveSessionSummary } from '@shared/sidebar-summaries';
import {
  makeItem,
  makeSummary,
  makeWorktree,
} from '@renderer/features/app-sidebar/_testing/row-presentation-fixtures';
import type { RowLayout } from '@renderer/features/app-sidebar/sidebar-options-model';
import type { SidebarItem } from '@renderer/features/app-sidebar/sidebar-projection';
import { mount, unmountAll } from './mount';

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'worktrees.listArchived') return { success: true, data: { lanes: [] } };
      if (channel === 'solo.getState') return { success: true, data: null };
      if (channel === 'appSettings.getWithMeta') return { value: 'chord-dark' };
      if (channel === 'app.setWindowChromeTheme') return undefined;
      throw new Error(`the rail asked the main process for ${channel}`);
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

const { SidebarGroupList } = await import('@renderer/features/app-sidebar/sidebar-work-item-list');
const { ThemeProvider } = await import('@renderer/lib/providers/theme-provider');
const { ModalProvider } = await import('@renderer/lib/modal/modal-provider');
const { DEFAULT_SIDEBAR_OPTIONS } = await import(
  '@renderer/features/app-sidebar/sidebar-options-model'
);

let calls: string[] = [];
const record = (name: string) => (id: string) => void calls.push(`${name}:${id}`);

const FIRST = makeItem({ id: 'wi-1', name: 'Fix the login form', unread: true });
const SECOND = makeItem({ id: 'wi-2', name: 'Rename the parser', worktreeCount: 2 });

function makeSession(
  sessionId: string,
  title: string,
  providerId = 'claude'
): SidebarLiveSessionSummary {
  return {
    sessionId,
    kind: 'chat',
    title,
    providerId,
    lastActiveAt: Math.floor(Date.now() / 1000) - 300,
    subagents: [],
  };
}

interface RailProps {
  items?: SidebarItem[];
  layout?: RowLayout;
  width?: number;
  /** Live in SECOND's primary lane, which is then expanded. */
  sessions?: SidebarLiveSessionSummary[];
  activeId?: string;
  /** Opening a session also opens its item, as the app does. */
  opensItem?: boolean;
}

function Rail({
  items = [FIRST, SECOND],
  layout = 'compact',
  width = 260,
  sessions = [],
  activeId: firstActiveId = 'wi-1',
  opensItem = false,
}: RailProps) {
  const [activeId, setActiveId] = useState(firstActiveId);
  return (
    <ThemeProvider>
      <ModalProvider>
        <div data-scroller style={{ width, overflowY: 'auto' }}>
          <SidebarGroupList
            groups={[{ kind: 'repo', key: 'repo-a', label: 'devstation', tooltip: null, items }]}
            discovered={{
              sourcesByRepo: new Map(),
              failuresByRepo: new Map(),
              actions: { onAdopt: () => {}, onHideReview: () => {} },
            }}
            repoActions={{
              onNewWorkItem: record('new'),
              onOpenRepositorySettings: record('settings'),
              onChooseIcon: () => {},
              onDetectIcon: () => {},
              detectingRepoId: null,
              onArchive: record('archive-repo'),
            }}
            onDoneOpenChange={() => {}}
            options={{ ...DEFAULT_SIDEBAR_OPTIONS, rowLayout: layout }}
            view="repo"
            activeWorkItemId={activeId}
            expandedItemIds={sessions.length > 0 ? ['wi-2'] : []}
            pinnedIds={[]}
            summaryMap={
              new Map([
                ['wi-1', makeSummary({ id: 'wi-1' })],
                [
                  'wi-2',
                  makeSummary({
                    id: 'wi-2',
                    worktrees: [
                      makeWorktree({ liveSessions: sessions }),
                      makeWorktree({ id: 'wt-2', isPrimary: false }),
                    ],
                  }),
                ],
              ])
            }
            jumpIndexById={new Map()}
            repoIdentities={new Map([['repo-a', null]])}
            actions={{
              onOpen: record('open'),
              onTogglePinned: record('pin'),
              onSetReadState: record('read'),
              onCopyBranch: () => {},
              onMarkDone: record('done'),
              onShare: () => {},
              shareAvailability: () => ({ kind: 'available' }),
              onDelete: record('delete'),
              onToggleExpanded: record('expand'),
              onFocusSession: (itemId, sessionId) => {
                calls.push(`session:${itemId}/${sessionId}`);
                if (opensItem) setActiveId(itemId);
              },
              onOpenArtifact: () => {},
              onOpenLane: () => {},
              onPromoteLane: () => {},
              onArchiveLane: () => {},
              onDeleteLane: () => {},
              onDeleteArchivedLane: () => {},
              restoreArchivedLane: async () => {},
            }}
          />
        </div>
      </ModalProvider>
    </ThemeProvider>
  );
}

const renderRail = (props: RailProps = {}): HTMLElement => mount(<Rail {...props} />);

/** What a screen reader would call the focused control: its aria-label, else its text. */
function focusedName(): string {
  const focused = document.activeElement;
  if (!focused || focused === document.body) return '(nothing)';
  return focused.getAttribute('aria-label') ?? focused.textContent?.trim() ?? '';
}

/** The text the control's aria-describedby points at. */
function description(control: HTMLElement): string | null {
  const id = control.getAttribute('aria-describedby');
  return id === null ? null : (document.getElementById(id)?.textContent ?? `(no #${id})`);
}

/** Tabs forward until `name` is focused; the names passed on the way are the failure message. */
async function tabTo(name: string): Promise<HTMLElement> {
  const passed: string[] = [];
  for (let step = 0; step < 15; step += 1) {
    await userEvent.keyboard('{Tab}');
    passed.push(focusedName());
    if (focusedName() === name) return document.activeElement as HTMLElement;
  }
  throw new Error(`Tab never reached "${name}"; it reached: ${passed.join(' | ')}`);
}

/** A session's row by its whole accessible name; under an expanded row it shows no agent. */
const sessionRow = (title: string) =>
  page.getByRole('button', { name: new RegExp(`^(Claude Code )?${title} 5m$`) }).element();

async function tabToSession(title: string): Promise<HTMLElement> {
  const row = sessionRow(title) as HTMLElement;
  for (let step = 0; step < 15 && document.activeElement !== row; step += 1) {
    await userEvent.keyboard('{Tab}');
  }
  expect(document.activeElement).toBe(row);
  return row;
}

/** The work item's preview, which hovering or focusing its row brings up after a delay. */
const preview = () => document.querySelector('[data-slot="hover-card-content"]');

function menuItem(name: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === name
  );
}

beforeEach(async () => {
  calls = [];
  // A pointer left over a row by the last test would reveal its actions for this one.
  await userEvent.unhover(document.body);
});
afterEach(unmountAll);

describe('the left rail by keyboard', () => {
  it('collapses and opens a group from its focused header with Enter and Space', async () => {
    const rail = renderRail();
    const header = await tabTo('devstation');
    expect(header.getAttribute('aria-expanded')).toBe('true');

    await userEvent.keyboard('{Enter}');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(rail.textContent).not.toContain('Rename the parser');

    await userEvent.keyboard(' ');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(rail.textContent).toContain('Rename the parser');
  });

  it('reaches a repository header’s menu and new-item button', async () => {
    renderRail();
    const options = await tabTo('devstation options');
    // A focused control nobody can see is no better than one that is not there.
    expect(options.getBoundingClientRect().width).toBeGreaterThan(16);
    await tabTo('New work item in devstation');
    await userEvent.keyboard('{Enter}');
    expect(calls).toEqual(['new:repo-a']);
  });

  it('keeps the group open when an item is chosen from its menu', async () => {
    renderRail();
    const header = await tabTo('devstation');
    await tabTo('devstation options');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(menuItem('Repository settings')).toBeDefined());
    await userEvent.click(menuItem('Repository settings')!);
    expect(calls).toEqual(['settings:repo-a']);
    expect(header.getAttribute('aria-expanded')).toBe('true');
  });

  it('opens a row once with Enter, and marks the open and the unread one', async () => {
    renderRail();
    const first = await tabTo('Fix the login form');
    expect(description(first)).toBe('Unread');
    expect(first.getAttribute('aria-current')).toBe('page');
    const second = await tabTo('Rename the parser');
    expect(second.getAttribute('aria-current')).toBeNull();
    expect(description(second)).toBeNull();

    await userEvent.keyboard('{Enter}');
    expect(calls).toEqual(['open:wi-2']);
  });

  it('still opens a row clicked beside its title', async () => {
    const rail = renderRail();
    const row = rail.querySelectorAll<HTMLElement>('[data-sidebar-row]')[1];
    await userEvent.click(row, { position: { x: 6, y: 5 } });
    expect(calls).toEqual(['open:wi-2']);
  });

  it('expands a row from its chevron without opening it', async () => {
    renderRail();
    const chevron = await tabTo('Details of Rename the parser');
    expect(chevron.getAttribute('aria-expanded')).toBe('false');
    await userEvent.keyboard('{Enter}');
    expect(calls).toEqual(['expand:wi-2']);
  });

  for (const layout of ['compact', 'detailed'] as const) {
    it(`opens a ${layout} row's menu from its actions button, and Escape returns there`, async () => {
      renderRail({ items: [FIRST], layout });
      const actions = await tabTo('Work item actions');
      expect(actions.getBoundingClientRect().width).toBeGreaterThan(16);

      await userEvent.keyboard('{Enter}');
      await vi.waitFor(() => expect(menuItem('Pin')).toBeDefined());
      expect(calls).toEqual([]);

      await userEvent.keyboard('{Escape}');
      await vi.waitFor(() => expect(menuItem('Pin')).toBeUndefined());
      expect(document.activeElement).toBe(actions);
    });
  }

  for (const layout of ['compact', 'detailed'] as const) {
    it(`never scrolls a narrow rail sideways for a long unread ${layout} title`, () => {
      const name = 'A work item title far longer than the narrowest rail can ever show at once';
      const rail = renderRail({
        items: [makeItem({ id: 'wi-3', name, unread: true })],
        layout,
        width: 200,
      });
      const scroller = rail.querySelector<HTMLElement>('[data-scroller]')!;
      expect(scroller.scrollWidth).toBe(scroller.clientWidth);
    });
  }

  it('opens the row menu with Shift+F10 on the focused row', async () => {
    renderRail();
    await tabTo('Rename the parser');
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await vi.waitFor(() => expect(menuItem('Mark unread')).toBeDefined());
  });

  // The same sessions are drawn by two components: under an expanded row, and inside the open card.
  for (const [where, activeId] of [
    ['under an expanded row', 'wi-1'],
    ['inside the open card', 'wi-2'],
  ] as const) {
    describe(`live sessions ${where}`, () => {
      it('opens the focused session, and nothing else, with Enter and with Space', async () => {
        renderRail({ sessions: [makeSession('s-1', 'Write the parser tests')], activeId });
        const row = await tabToSession('Write the parser tests');
        expect(row.getAttribute('role') ?? row.tagName).toMatch(/^button$/i);

        await userEvent.keyboard('{Enter}');
        expect(calls).toEqual(['session:wi-2/s-1']);
        await userEvent.keyboard(' ');
        expect(calls).toEqual(['session:wi-2/s-1', 'session:wi-2/s-1']);
      });

      it('keeps focus on the session once its item is open, with no preview over it', async () => {
        const sessions = [makeSession('s-0', 'Lint'), makeSession('s-1', 'Write the parser tests')];
        renderRail({ sessions, activeId, opensItem: true });
        await tabToSession('Write the parser tests');
        await userEvent.keyboard('{Enter}');
        expect(document.activeElement).toBe(sessionRow('Write the parser tests'));
        await new Promise((resolve) => setTimeout(resolve, 600)); // twice the preview's delay
        expect(preview()).toBeNull();
      });

      it('marks the focused session', async () => {
        renderRail({ sessions: [makeSession('s-1', 'Write the parser tests')], activeId });
        const row = await tabToSession('Write the parser tests');
        const focused = getComputedStyle(row).boxShadow;
        row.blur();
        expect(focused).not.toBe(getComputedStyle(row).boxShadow);
      });

      it('names a session in full when its row shows only where it differs', async () => {
        const rail = renderRail({
          sessions: [
            makeSession('s-1', 'Remember the codeword ALPHA'),
            makeSession('s-2', 'Remember the codeword BRAVO'),
          ],
          activeId,
        });
        expect(rail.textContent).toContain('…BRAVO');
        await tabToSession('Remember the codeword ALPHA');
        await tabToSession('Remember the codeword BRAVO');
        await userEvent.keyboard('{Enter}');
        expect(calls).toEqual(['session:wi-2/s-2']);
      });

      it('opens a session clicked at the far edge of its row', async () => {
        const rail = renderRail({
          sessions: [makeSession('s-1', 'Write the parser tests')],
          activeId,
        });
        const lane = rail.querySelector('[data-lane-row="wt-1"]')!.getBoundingClientRect();
        const title = rail.querySelector('[title="Write the parser tests"]')!;
        const y = title.getBoundingClientRect().top + title.getBoundingClientRect().height / 2;
        const atEdge = document.elementFromPoint(lane.right - 4, y);
        if (!(atEdge instanceof HTMLElement)) throw new Error('nothing at the row’s far edge');
        const box = atEdge.getBoundingClientRect();
        const position = { x: lane.right - 4 - box.left, y: y - box.top };
        await userEvent.click(atEdge, { position });
        expect(calls).toEqual(['session:wi-2/s-1']);
      });
    });
  }

  it('closes the open item’s preview when a session in its card is opened', async () => {
    renderRail({ sessions: [makeSession('s-1', 'Write the parser tests')], activeId: 'wi-2' });
    await tabTo('Rename the parser');
    await vi.waitFor(() => expect(preview()).not.toBeNull());
    await tabToSession('Write the parser tests');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(preview()).toBeNull());
  });

  it('names a session in the open card by its agent, its title and when it was last active', () => {
    renderRail({
      sessions: [makeSession('s-1', 'Fix it'), makeSession('s-2', 'Fix it', 'codex')],
      activeId: 'wi-2',
    });
    for (const agent of ['Claude Code', 'Codex']) {
      const row = page.getByRole('button', { name: new RegExp(`^${agent} Fix it 5m$`) });
      expect(row.elements()).toHaveLength(1);
    }
  });
});
