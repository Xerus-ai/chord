import { useCallback, useLayoutEffect, useRef } from 'react';

/** Marks a live session's row in the open card, where focus goes once its item opens. */
export const SESSION_ROW_ATTRIBUTE = 'data-session-row';

/**
 * Keeps the keyboard's place when a session is opened from under an expanded row. Its item becomes
 * the open one, whose card draws its sessions itself (`WorkItemCardChildren`), so the focused row
 * is taken away. The returned function notes the session; once the open item has changed and
 * nothing else has taken focus, focus moves to that session's row in the card.
 */
export function useFocusOpenedSession(
  activeWorkItemId: string | null
): (sessionId: string) => void {
  const opened = useRef<string | null>(null);

  useLayoutEffect(() => {
    const sessionId = opened.current;
    opened.current = null;
    if (sessionId === null || document.activeElement !== document.body) return;
    document
      .querySelector<HTMLElement>(`[${SESSION_ROW_ATTRIBUTE}="${CSS.escape(sessionId)}"]`)
      ?.focus();
  }, [activeWorkItemId]);

  return useCallback((sessionId) => {
    opened.current = sessionId;
  }, []);
}
