/**
 * A comment being written on a page element survives the page being prepared again
 * (devstation-tv8n.190), in real Chromium with a real sandboxed frame. The bug this catches: a
 * page view that swaps itself for "Preparing page…", or for why the page could not be built, and
 * takes the comment card and a refused comment's text with it.
 *
 * Only the preload bridge is supplied; the page it hands out picks its own heading.
 */
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { PickedElement } from '@shared/artifact-frame-messages';
import { artifactContentUpdateChannel } from '@shared/events/artifactEvents';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const HEADING: PickedElement = {
  chordId: 'h1',
  tagName: 'h1',
  text: 'Checkout',
  html: '<h1>Checkout</h1>',
  selector: 'body > h1',
  sourceLocation: null,
  sourceLocationOf: null,
  rect: { x: 0, y: 0, width: 100, height: 20 },
};
const PICK = JSON.stringify({ type: 'chord:element-picked', element: HEADING });
const PICKING_PAGE = `data:text/html,${encodeURIComponent(
  `<h1>Checkout</h1><script>parent.postMessage(${PICK}, '*')</script>`
)}`;
const REBUILT_PAGE = `data:text/html,${encodeURIComponent('<h1>Checkout 2</h1>')}`;

const cloudVersion = {
  versionId: 'v1',
  versionNumber: 1,
  trigger: 'manual',
  authorName: 'Dana',
  createdAt: '2026-12-01T00:00:00.000Z',
};
const prepared = (url: string) => ({ success: true, data: { url, ...cloudVersion } });

let answerPrepare: () => unknown = () => prepared(PICKING_PAGE);
const listeners = new Map<string, Set<(payload: unknown) => void>>();

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'artifactPages.prepare') return answerPrepare();
      if (channel === 'artifactPages.prepareCloud') return answerPrepare();
      throw new Error(`the page view asked the main process for ${channel}`);
    },
    eventOn: (channel: string, cb: (payload: unknown) => void) => {
      const subscribers = listeners.get(channel) ?? new Set();
      listeners.set(channel, subscribers.add(cb));
      return () => subscribers.delete(cb);
    },
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

const { CloudPageView } = await import('@renderer/features/artifacts/cloud/cloud-page-view');
const { ArtifactPageView } = await import('@renderer/features/artifacts/page/artifact-page-view');
const { ThemeContext } = await import('@renderer/lib/providers/theme-provider');

const theme = {
  theme: 'chord-dark' as const,
  setTheme: () => {},
  toggleTheme: () => {},
  effectiveTheme: 'chord-dark' as const,
};

type OnComment = (element: PickedElement, body: string) => Promise<boolean>;
let bumpReloadSignal: () => void = () => {};

function Page({ kind, onComment }: { kind: 'own' | 'shared'; onComment: OnComment }) {
  const [reloadSignal, setReloadSignal] = useState(0);
  useEffect(() => {
    bumpReloadSignal = () => flushSync(() => setReloadSignal((n) => n + 1));
  }, []);
  const shared = {
    artifactId: 'art-1',
    title: 'Checkout',
    previewVersion: null,
    mode: 'pick' as const,
    onComment,
    pins: [],
    selectedPin: null,
    onPinSelected: () => {},
  };
  return (
    <ThemeContext.Provider value={theme}>
      <div style={{ position: 'relative', width: 700, height: 500, display: 'flex' }}>
        {kind === 'own' ? (
          <ArtifactPageView {...shared} source="<h1>Checkout</h1>" onTextEdited={() => {}} />
        ) : (
          <CloudPageView {...shared} workItemId="wi-1" reloadSignal={reloadSignal} />
        )}
      </div>
    </ThemeContext.Provider>
  );
}

/** The page's file changed (its author's view), or a new version came (a teammate's). */
function changePage(kind: 'own' | 'shared'): void {
  if (kind === 'shared') return bumpReloadSignal();
  const update = {
    artifactId: 'art-1',
    workItemId: 'wi-1',
    filePath: 'checkout.html',
    content: '<h1>Checkout 2</h1>',
  };
  for (const cb of listeners.get(artifactContentUpdateChannel.name) ?? []) cb(update);
}

const field = (view: HTMLElement) =>
  view.querySelector<HTMLTextAreaElement>('[data-testid="ask-agent-card"] textarea');

async function writeComment(view: HTMLElement): Promise<void> {
  // The pick comes from a sandboxed frame, a process of its own: seconds when the machine is busy.
  await vi.waitFor(() => expect(field(view)).not.toBeNull(), { timeout: 10_000 });
  await userEvent.fill(field(view)!, 'Too big');
  await userEvent.keyboard('{Enter}');
}

afterEach(() => {
  unmountAll();
  listeners.clear();
  answerPrepare = () => prepared(PICKING_PAGE);
});

describe.each(['own', 'shared'] as const)('a comment on a page element (%s page)', (kind) => {
  it('keeps a refused comment while the page is prepared again, and after', async () => {
    const posts: string[] = [];
    const view = mount(
      <Page
        kind={kind}
        onComment={async (_, body) => {
          posts.push(body);
          return false;
        }}
      />
    );
    await writeComment(view);
    await vi.waitFor(() => expect(posts).toEqual(['Too big']));

    let finishPrepare: (page: unknown) => void = () => {};
    answerPrepare = () => new Promise((resolve) => (finishPrepare = resolve));
    changePage(kind);
    await vi.waitFor(() => expect(view.textContent).toContain('Preparing page…'));
    expect(field(view)?.value).toBe('Too big');

    finishPrepare(prepared(REBUILT_PAGE));
    await vi.waitFor(() => expect(view.querySelector('iframe')?.src).toContain('Checkout%202'));
    expect(view.textContent).not.toContain('Preparing page…');
    expect(field(view)?.value).toBe('Too big');
  });

  it('closes its card when the comment is stored after the page failed to build', async () => {
    let store: (stored: boolean) => void = () => {};
    const view = mount(
      <Page kind={kind} onComment={() => new Promise((resolve) => (store = resolve))} />
    );
    await writeComment(view);
    await vi.waitFor(() => expect(field(view)?.readOnly).toBe(true));

    answerPrepare = () => ({
      success: false,
      error: { type: 'compile_error', message: 'line 3: unexpected token' },
    });
    changePage(kind);
    await vi.waitFor(() => expect(view.textContent).toContain('line 3: unexpected token'));
    expect(field(view)?.value).toBe('Too big');

    store(true);
    await vi.waitFor(() => expect(field(view)).toBeNull());
  });
});
