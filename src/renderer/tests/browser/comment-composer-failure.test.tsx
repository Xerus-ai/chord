/**
 * A comment that fails to post stays where it was written (devstation-tv8n.190), in real
 * Chromium. The bug these catch: a composer that clears itself, or closes, before it knows
 * whether the comment was stored, so a refused comment's text is gone.
 *
 * The comments card, the picked element's card and the document editor run on the real comment
 * hooks and toaster. Only the preload bridge is supplied: each test says what main answers.
 */
import { QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { PickedElement } from '@shared/artifact-frame-messages';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const STORED_AT = 1_790_000_000;

function row(id: string, body: string, parentCommentId: string | null = null) {
  return {
    id,
    parentCommentId,
    body,
    authorName: 'Dana',
    anchorKey: null,
    anchorText: null,
    resolved: 0,
    createdAt: STORED_AT,
  };
}

interface AddCommentArgs {
  body: string;
  parentCommentId: string | null;
  anchorText: string | null;
}

const REFUSED = { success: false, error: { type: 'db_error', message: 'the disk is full' } };
const stored = (args: AddCommentArgs) => ({
  success: true,
  data: { comment: row('c-new', args.body, args.parentCommentId) },
});

let posts: AddCommentArgs[] = [];
let answerPost: (args: AddCommentArgs) => unknown = stored;
let answerList: () => unknown = () => ({ success: true, data: { comments: [] } });
let signedIn = false;

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: unknown[]) => {
      if (channel === 'account.getSession') return { isSignedIn: signedIn, user: null };
      if (channel === 'account.getAccessToken') return null;
      if (channel === 'artifacts.get') {
        return { success: true, data: { artifact: { id: 'art-1', cloudId: null } } };
      }
      if (channel === 'artifacts.listComments') return answerList();
      if (channel === 'artifacts.addComment') {
        posts.push(args[0] as AddCommentArgs);
        return answerPost(args[0] as AddCommentArgs);
      }
      throw new Error(`the comments UI asked the main process for ${channel}`);
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

const { ArtifactEditor } = await import('@renderer/features/artifacts/artifact-editor');
const { CommentMentionsContext } = await import('@renderer/features/artifacts/comment-mentions');
const { CommentsCard } = await import('@renderer/features/artifacts/comments-card');
const { PagePickCard } = await import('@renderer/features/artifacts/page/page-pick');
const { useArtifactWorkspaceComments } = await import(
  '@renderer/features/artifacts/use-artifact-workspace-comments'
);
const { ACCOUNT_SESSION_KEY } = await import('@renderer/lib/hooks/useAccount');
const { SyncSocketContextProvider } = await import('@renderer/lib/sync/sync-socket-provider');
const { Toaster } = await import('@renderer/lib/ui/sonner');

const HEADING: PickedElement = {
  chordId: 'h-1',
  tagName: 'h1',
  text: 'Checkout',
  html: '<h1>Checkout</h1>',
  selector: 'body > h1',
  sourceLocation: null,
  sourceLocationOf: null,
  rect: { x: 0, y: 0, width: 100, height: 20 },
};

type Surface = 'card' | 'page' | 'document';

function Workspace({ surface }: { surface: Surface }) {
  const [picked, setPicked] = useState<PickedElement | null>(HEADING);
  const comments = useArtifactWorkspaceComments({
    workItemId: 'wi-1',
    artifactId: 'art-1',
    enabled: true,
    pageSource: null,
    agentActions: false,
    cardOpen: surface === 'card',
    openCard: () => {},
    closeCard: () => {},
    emptyHint: 'Select text to comment.',
    focusCommentId: null,
    onFocusHandled: () => {},
  });
  return (
    <div style={{ position: 'relative', width: 900, height: 600, display: 'flex' }}>
      {surface === 'card' && <CommentsCard {...comments.cardProps} />}
      {surface === 'page' && picked && (
        <PagePickCard
          picked={picked}
          onComment={comments.page.onComment}
          onRelease={() => setPicked(null)}
        />
      )}
      {surface === 'document' && (
        <ArtifactEditor
          content="<p>Payments</p><p>Refunds</p>"
          onUpdate={() => {}}
          hasCloudCopy={false}
          source="local"
          pushAgentContent={false}
          workItemId="wi-1"
          {...comments.document}
        />
      )}
      <Toaster />
    </div>
  );
}

function render(surface: Surface): { view: HTMLElement; client: QueryClient } {
  const client = new QueryClient();
  const view = mount(
    <SyncSocketContextProvider>
      <CommentMentionsContext.Provider value={false}>
        <Workspace surface={surface} />
      </CommentMentionsContext.Provider>
    </SyncSocketContextProvider>,
    client
  );
  return { view, client };
}

function button(view: HTMLElement, name: string): HTMLButtonElement {
  // The last match: a reply box's own "Reply" comes after the thread's "Reply" link.
  const found = [...view.querySelectorAll('button')].filter((b) => b.textContent?.trim() === name);
  const last = found.at(-1);
  if (!last) throw new Error(`no "${name}" button in: ${view.textContent}`);
  return last;
}

function field(view: HTMLElement, placeholder: string): HTMLTextAreaElement | null {
  return view.querySelector(`textarea[placeholder="${placeholder}"]`);
}

async function type(view: HTMLElement, placeholder: string, text: string) {
  await vi.waitFor(() => expect(field(view, placeholder)).not.toBeNull());
  await userEvent.fill(field(view, placeholder)!, text);
}

async function expectFailureShown(): Promise<void> {
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain('Adding comment failed: the disk is full')
  );
}

/** Holds the post open until the test answers it. */
function holdPost(): (answer: 'store' | 'refuse') => void {
  let settle: (answer: unknown) => void = () => {};
  let held: AddCommentArgs | null = null;
  answerPost = (args) => {
    held = args;
    return new Promise((resolve) => (settle = resolve));
  };
  return (answer) => {
    if (!held) throw new Error('nothing was posted');
    settle(answer === 'store' ? stored(held) : REFUSED);
  };
}

/** Longer than React needs to render an answer: for asserting that nothing changed. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeEach(() => {
  posts = [];
  answerPost = stored;
  answerList = () => ({ success: true, data: { comments: [] } });
  signedIn = false;
});

afterEach(async () => {
  unmountAll();
  const { toast } = await import('sonner');
  toast.dismiss();
});

const FILE_COMMENT = 'Comment on the file…';

describe('a comment on the file', () => {
  it('stays in the field when it is refused, says why, and can be posted again', async () => {
    const { view } = render('card');
    answerPost = () => REFUSED;
    await type(view, FILE_COMMENT, 'The total is wrong');
    await userEvent.click(button(view, 'Post'));

    await expectFailureShown();
    expect(field(view, FILE_COMMENT)?.value).toBe('The total is wrong');

    answerPost = stored;
    await userEvent.click(button(view, 'Post'));
    await vi.waitFor(() => expect(field(view, FILE_COMMENT)?.value).toBe(''));
    expect(posts.map((p) => p.body)).toEqual(['The total is wrong', 'The total is wrong']);
    expect(view.textContent).toContain('The total is wrong');
  });

  it('is posted once and cannot change while the post is pending', async () => {
    const { view } = render('card');
    const answer = holdPost();
    await type(view, FILE_COMMENT, 'The total is wrong');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    await vi.waitFor(() => expect(button(view, 'Post').disabled).toBe(true));

    await userEvent.keyboard(' again{Enter}');
    await settled();
    expect(posts).toHaveLength(1);
    expect(field(view, FILE_COMMENT)?.value).toBe('The total is wrong');

    answer('store');
    await vi.waitFor(() => expect(field(view, FILE_COMMENT)?.value).toBe(''));
    await userEvent.keyboard('Next one');
    expect(field(view, FILE_COMMENT)?.value).toBe('Next one');
    expect(button(view, 'Post').disabled).toBe(false);
  });
});

describe('focus after a refused post sent from its button', () => {
  it.each([
    ['card', FILE_COMMENT, 'Post'],
    ['page', 'Add a comment…', 'Comment'],
  ] as const)('is back in the %s composer', async (surface, placeholder, send) => {
    const { view } = render(surface);
    const answer = holdPost();
    await type(view, placeholder, 'The total is wrong');
    // Past the card's own focus on opening, which would hide a lost focus.
    await settled();
    button(view, send).focus();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(button(view, send).disabled).toBe(true));
    answer('refuse');
    await expectFailureShown();
    await vi.waitFor(() => expect(document.activeElement).toBe(field(view, placeholder)));
  });
});

describe('a reply', () => {
  async function openReply(): Promise<ReturnType<typeof render>> {
    answerList = () => ({ success: true, data: { comments: [row('c-1', 'Which currency?')] } });
    const rendered = render('card');
    const { view } = rendered;
    await vi.waitFor(() => expect(view.querySelector('[data-comment-thread="1"]')).not.toBeNull());
    await userEvent.click(view.querySelector('[data-comment-thread="1"]')!);
    await userEvent.click(button(view, 'Reply'));
    await type(view, 'Reply…', 'Euros');
    return rendered;
  }

  it('keeps its box and text when it is refused, and closes once it is stored', async () => {
    const { view } = await openReply();
    answerPost = () => REFUSED;
    await userEvent.click(button(view, 'Reply'));
    await expectFailureShown();
    expect(field(view, 'Reply…')?.value).toBe('Euros');

    answerPost = stored;
    await userEvent.click(button(view, 'Reply'));
    await vi.waitFor(() => expect(field(view, 'Reply…')).toBeNull());
    expect(posts.at(-1)).toMatchObject({ body: 'Euros', parentCommentId: 'c-1' });
    expect(view.textContent).toContain('Euros');
  });

  it('keeps its text while the comments are read again, and when that read fails', async () => {
    const { view, client } = await openReply();
    let failRead: (reason: Error) => void = () => {};
    answerList = () => new Promise((_, reject) => (failRead = reject));
    // Signing in reads the comments again, as a reconnect or a teammate's comment does.
    signedIn = true;
    await client.invalidateQueries({ queryKey: [...ACCOUNT_SESSION_KEY] });
    await settled();
    expect(field(view, 'Reply…')?.value).toBe('Euros');

    failRead(new Error('no connection'));
    await vi.waitFor(() =>
      expect(view.querySelector('[role="alert"]')?.textContent).toContain('no connection')
    );
    expect(field(view, 'Reply…')?.value).toBe('Euros');
  });

  it('leaves a box opened after Cancel alone when the cancelled post lands', async () => {
    const { view } = await openReply();
    const answer = holdPost();
    await userEvent.click(button(view, 'Reply'));
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    await userEvent.click(button(view, 'Cancel'));
    await userEvent.click(button(view, 'Reply'));
    await type(view, 'Reply…', 'Or dollars');

    answer('store');
    await vi.waitFor(() => expect(view.textContent).toContain('Euros'));
    expect(field(view, 'Reply…')?.value).toBe('Or dollars');
  });
});

describe('a comment on a picked page element', () => {
  it('keeps its card and text when it is refused, and releases the pick once it is stored', async () => {
    const { view } = render('page');
    const answer = holdPost();
    await type(view, 'Add a comment…', 'Too big');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(button(view, 'Comment').disabled).toBe(true));
    await userEvent.keyboard('{Enter}');
    answer('refuse');
    await expectFailureShown();
    expect(posts).toHaveLength(1);
    expect(field(view, 'Add a comment…')?.value).toBe('Too big');

    answerPost = stored;
    await userEvent.click(button(view, 'Comment'));
    await vi.waitFor(() => expect(field(view, 'Add a comment…')).toBeNull());
    expect(posts.at(-1)).toMatchObject({ body: 'Too big', anchorText: '<h1> Checkout' });
  });
});

describe('a comment on a document selection', () => {
  it('keeps its composer when it is refused after the selection moved, and closes once stored', async () => {
    const { view } = render('document');
    await vi.waitFor(() => expect(view.querySelectorAll('.ProseMirror p')).toHaveLength(2));
    const [first, second] = view.querySelectorAll('.ProseMirror p');
    // On the word: the line is wider than its text.
    await userEvent.dblClick(first, { position: { x: 20, y: 10 } });
    await vi.waitFor(() =>
      expect(document.querySelector('button[title="Comment"]')).not.toBeNull()
    );
    await userEvent.click(document.querySelector('button[title="Comment"]')!);
    const answer = holdPost();
    await type(view, 'Add a comment…', 'Name the provider');
    await userEvent.click(button(view, 'Comment'));
    await vi.waitFor(() => expect(posts).toHaveLength(1));

    // Right of the toolbar and the composer, which cover the start of the line.
    await userEvent.click(second, { position: { x: 760, y: 10 } });
    await vi.waitFor(() => expect(second.contains(window.getSelection()!.anchorNode)).toBe(true));
    answer('refuse');
    await expectFailureShown();
    expect(field(view, 'Add a comment…')?.value).toBe('Name the provider');

    answerPost = stored;
    await userEvent.click(button(view, 'Comment'));
    await vi.waitFor(() => expect(field(view, 'Add a comment…')).toBeNull());
    expect(posts.map((p) => p.anchorText)).toEqual(['Payments', 'Payments']);
  });

  it('moves a refused comment to a new selection when Comment is clicked again', async () => {
    const { view } = render('document');
    await vi.waitFor(() => expect(view.querySelectorAll('.ProseMirror p')).toHaveLength(2));
    const [first, second] = view.querySelectorAll('.ProseMirror p');
    const toolbarComment = () => document.querySelector('button[title="Comment"]');
    await userEvent.dblClick(first, { position: { x: 20, y: 10 } });
    await vi.waitFor(() => expect(toolbarComment()).not.toBeNull());
    await userEvent.click(toolbarComment()!);
    answerPost = () => REFUSED;
    await type(view, 'Add a comment…', 'Name the provider');
    await userEvent.click(button(view, 'Comment'));
    await expectFailureShown();

    // The composer covers the second line, so its word is selected without the mouse.
    view.querySelector<HTMLElement>('.ProseMirror')!.focus();
    window.getSelection()!.selectAllChildren(second);
    await vi.waitFor(() => expect(toolbarComment()).not.toBeNull());
    await userEvent.click(toolbarComment()!);
    await vi.waitFor(() => expect(document.activeElement).toBe(field(view, 'Add a comment…')));
    expect(field(view, 'Add a comment…')?.value).toBe('Name the provider');

    answerPost = stored;
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(field(view, 'Add a comment…')).toBeNull());
    expect(posts.map((p) => p.anchorText)).toEqual(['Payments', 'Refunds']);
  });
});
