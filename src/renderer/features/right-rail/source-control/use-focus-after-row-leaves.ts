import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { useModalStore } from '@renderer/lib/modal/modal-store';
import type { ChangesTreeRow } from './changes-tree';

/** Marks a row's main button, the one focus returns to. */
export const TREE_ROW_ATTRIBUTE = 'data-changes-row';

/**
 * Focus is on nothing, or in the confirm dialog, already closed and about to drop it. Matched by
 * the modal's own popup: a popover is a `role="dialog"` too, and what is typed there stays there.
 */
function isFocusLost(): boolean {
  const focused = document.activeElement;
  if (focused === null || focused === document.body) return true;
  return (
    !useModalStore.getState().isOpen && focused.closest('[data-slot="dialog-content"]') !== null
  );
}

/**
 * Keeps the keyboard's place in the Changes tree. Staging a file takes its row, and the focused
 * button in it, out of that group, which leaves focus nowhere. The returned function notes the row
 * an action was taken on; once that row is gone and nothing else has taken focus, focus moves to
 * the row that followed it, the nearest one before it when it was the last, or the first row when
 * none of the old ones is left.
 */
export function useFocusAfterRowLeaves(
  rows: readonly ChangesTreeRow[],
  treeRef: RefObject<HTMLElement | null>
): (rowId: string) => void {
  const leaving = useRef<{ rowId: string; heirs: string[] } | null>(null);

  useLayoutEffect(() => {
    if (!leaving.current) return;
    const present = new Set(rows.map((row) => row.id));
    if (present.has(leaving.current.rowId)) return;
    const heir = leaving.current.heirs.find((id) => present.has(id)) ?? rows[0]?.id;
    leaving.current = null;
    if (heir === undefined || !isFocusLost()) return;
    treeRef.current
      ?.querySelector<HTMLElement>(`[${TREE_ROW_ATTRIBUTE}="${CSS.escape(heir)}"]`)
      ?.focus();
  }, [rows, treeRef]);

  return useCallback(
    (rowId) => {
      const ids = rows.map((row) => row.id);
      const index = ids.indexOf(rowId);
      leaving.current = {
        rowId,
        heirs: [...ids.slice(index + 1), ...ids.slice(0, index).reverse()],
      };
    },
    [rows]
  );
}
