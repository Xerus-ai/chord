/**
 * What the user does while a comment is being posted (devstation-tv8n.190), in real Chromium.
 * The bugs these catch: a composer that follows a Comment click on another selection with the
 * first comment still in it, so a retry lands on the wrong passage, or that closes under that
 * click; and an answer that takes the focus from where the user has gone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'account.getSession') return { isSignedIn: false, user: null };
      throw new Error(`the composer asked the main process for ${channel}`);
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

const { ArtifactEditor } = await import('@renderer/features/artifacts/artifact-editor');
const { CommentMentionsContext } = await import('@renderer/features/artifacts/comment-mentions');
const { CommentsCard } = await import('@renderer/features/artifacts/comments-card');

let answer: (stored: boolean) => void = () => {};
const posted: (string | null)[] = [];
const post = (about: string | null) => {
  posted.push(about);
  return new Promise<boolean>((resolve) => (answer = resolve));
};

const field = (view: HTMLElement) => view.querySelector('textarea')!;
const button = (view: HTMLElement, name: string) =>
  [...view.querySelectorAll('button')].find((b) => b.textContent === name)!;
const toolbarComment = () => document.querySelector('button[title="Comment"]');
/** Longer than React needs to render an answer. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

afterEach(() => {
  unmountAll();
  posted.length = 0;
});

describe('Comment on another selection while a document comment is posted', () => {
  async function commentOn(view: HTMLElement, paragraph: number): Promise<void> {
    await vi.waitFor(() => expect(view.querySelectorAll('.ProseMirror p')).toHaveLength(2));
    view.querySelector<HTMLElement>('.ProseMirror')!.focus();
    window.getSelection()!.selectAllChildren(view.querySelectorAll('.ProseMirror p')[paragraph]);
    await vi.waitFor(() => expect(toolbarComment()).not.toBeNull());
    await userEvent.click(toolbarComment()!);
  }

  it.each([
    { outcome: 'stored', text: '', quoted: 'Refunds' },
    { outcome: 'refused', text: 'Name the provider', quoted: 'Payments' },
  ])('waits until it is $outcome', async ({ outcome, text, quoted }) => {
    const view = mount(
      <CommentMentionsContext.Provider value={false}>
        <div style={{ width: 900, height: 600, display: 'flex' }}>
          <ArtifactEditor
            content="<p>Payments</p><p>Refunds</p>"
            onUpdate={() => {}}
            hasCloudCopy={false}
            source="local"
            pushAgentContent={false}
            workItemId="wi-1"
            onCommentCreate={(comment) => post(comment.anchor_text)}
          />
        </div>
      </CommentMentionsContext.Provider>
    );
    await commentOn(view, 0);
    await userEvent.fill(field(view), 'Name the provider');
    await userEvent.click(button(view, 'Comment'));
    await vi.waitFor(() => expect(posted).toEqual(['Payments']));

    await commentOn(view, 1);
    await settled();
    expect(view.textContent).toContain('Referenced: “Payments”');

    // The selection asked about is gone by the time the answer comes.
    await userEvent.click(view.querySelector('.ProseMirror p')!, { position: { x: 600, y: 5 } });
    expect(window.getSelection()!.isCollapsed).toBe(true);
    answer(outcome === 'stored');
    await vi.waitFor(() => expect(field(view).readOnly).toBe(false));
    await settled();
    expect(field(view).value).toBe(text);
    expect(view.textContent).toContain(`Referenced: “${quoted}”`);
  });
});

describe('a click elsewhere while a comment is posted', () => {
  it('keeps the focus from going back to the composer', async () => {
    const view = mount(
      <CommentMentionsContext.Provider value={false}>
        <div style={{ position: 'relative', width: 900, height: 500 }}>
          <CommentsCard
            workItemId="wi-1"
            visible={[]}
            counts={{ open: 0, resolved: 0 }}
            filter="open"
            onFilterChange={() => {}}
            selected={null}
            onSelect={() => {}}
            loading={false}
            error={null}
            emptyHint=""
            onClose={() => {}}
            onReply={() => post(null)}
            onResolve={() => {}}
            onUnresolve={() => {}}
            onAddComment={() => post(null)}
          />
        </div>
      </CommentMentionsContext.Provider>
    );
    await userEvent.fill(field(view), 'The total is wrong');
    button(view, 'Post').focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(button(view, 'Post').disabled).toBe(true));
    await userEvent.click(view.firstElementChild!, { position: { x: 20, y: 300 } });

    answer(false);
    await vi.waitFor(() => expect(button(view, 'Post').disabled).toBe(false));
    await settled();
    expect(document.activeElement).toBe(document.body);
  });
});
