import type { Editor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { MentionTextarea, type MentionTextareaHandle } from './mention-textarea';
import type { AnchoredComment } from './use-workspace-comment-handlers';

interface FloatingComposerProps {
  editor: Editor;
  workItemId: string;
  /** Changes when the user asks to comment on the current selection, also while this is open. */
  request: number;
  onSubmit: (comment: AnchoredComment) => Promise<boolean>;
  /** Cancelled, or the comment was stored. */
  onClose: () => void;
}

/** What the comment is on, and where its composer floats. */
interface ComposerAnchor {
  from: number;
  selectedText: string;
  top: number;
  left: number;
}

function anchorAtSelection(editor: Editor): ComposerAnchor | null {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  const domRect = editor.view.coordsAtPos(from);
  const editorRect = editor.view.dom.closest('.artifact-editor')?.getBoundingClientRect();
  if (!editorRect) return null;
  return {
    from,
    selectedText: editor.state.doc.textBetween(from, to, ' '),
    top: domRect.top - editorRect.top + 28,
    left: Math.min(domRect.left - editorRect.left, editorRect.width - 320),
  };
}

export function FloatingComposer({
  editor,
  workItemId,
  request,
  onSubmit,
  onClose,
}: FloatingComposerProps) {
  const composerRef = useRef<MentionTextareaHandle>(null);
  const [canSubmit, setCanSubmit] = useState(false);
  // The anchor is the selection the user asked to comment on. A click in the
  // document moves the selection but leaves the composer, and its text, there;
  // only asking again moves it (adjusted while rendering, as page-pick.tsx does).
  const [asked, setAsked] = useState(() => ({ request, anchor: anchorAtSelection(editor) }));
  if (asked.request !== request) {
    setAsked({ request, anchor: anchorAtSelection(editor) ?? asked.anchor });
  }
  // A comment being posted stays on its own passage until the answer.
  const [postingOn, setPostingOn] = useState<ComposerAnchor | null>(null);
  const anchor = postingOn ?? asked.anchor;

  const latestRequest = useRef(request);
  useEffect(() => {
    latestRequest.current = request;
    composerRef.current?.focus();
  }, [request]);

  if (!anchor) return null;
  const { from, selectedText, top, left } = anchor;

  const handleSubmit = async (body: string, mentionedUserIds: string[]) => {
    setPostingOn(anchor);
    const stored = await onSubmit({
      body,
      anchor_key: String(from),
      anchor_text: selectedText || null,
      mentioned_user_ids: mentionedUserIds,
    });
    setPostingOn(null);
    // A refused comment stays on what it was written about.
    if (!stored) setAsked({ request: latestRequest.current, anchor });
    return stored;
  };

  // Asked for again while the comment was posted: it now opens on that selection.
  const handlePosted = () => {
    if (latestRequest.current === asked.request) onClose();
  };

  return (
    <div
      className="absolute z-40 w-72 rounded-lg border border-border-strong bg-surface-inset p-3 shadow-lg"
      style={{ top, left }}
    >
      {selectedText && (
        <div className="mb-2.5 rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-tiny tracking-tiny leading-[1.4] text-text-passive">
          <span className="text-text-passive">Referenced:</span> &ldquo;
          {selectedText.length > 100 ? `${selectedText.slice(0, 100)}…` : selectedText}&rdquo;
        </div>
      )}
      <MentionTextarea
        ref={composerRef}
        workItemId={workItemId}
        placeholder="Add a comment…"
        autoFocus
        onSubmit={handleSubmit}
        onPosted={handlePosted}
        onCancel={onClose}
        onCanSubmitChange={setCanSubmit}
        className="w-full resize-none rounded-md border border-border bg-surface-raised px-2.5 py-2 text-body tracking-body text-text outline-none transition-colors placeholder:text-text-passive focus:border-border-strong"
      />
      <div className="mt-2 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2.5 py-1 text-tiny tracking-tiny font-medium text-text-passive transition-colors hover:text-text-muted"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => composerRef.current?.submit()}
          disabled={!canSubmit}
          className="rounded-md bg-action-bg px-3 py-1 text-tiny tracking-tiny font-semibold text-action-fg transition-[filter] hover:brightness-105 disabled:bg-action-bg-disabled disabled:text-action-fg-disabled"
        >
          Comment
        </button>
      </div>
    </div>
  );
}
