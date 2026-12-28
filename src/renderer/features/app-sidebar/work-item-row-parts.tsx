import { MoreVertical, Waves } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { statusTextClass } from '@renderer/lib/status-dot';
import { RelativeTime } from '@renderer/lib/ui/relative-time';
import { HIDDEN_WHILE_REVEALED, REVEALED_IN_ROW } from '@renderer/lib/ui/row-reveal';
import { cn } from '@renderer/utils/utils';
import type { StatusWord } from './row-presentation';
import type { ItemCompareCue, SidebarItem } from './sidebar-projection';

/**
 * The atoms both row layouts are built from. They live apart from either
 * layout so that Compact and Detailed can disagree about arrangement while
 * never disagreeing about what a title, a diff or a status word looks like.
 */

/**
 * The title rule: unread is semibold at full
 * foreground, read is normal at 80%. Contrast comes from weight, not from
 * fading every title.
 *
 * It is the row's button. The whole row opens the item for a pointer, so the
 * press is left to bubble to it rather than handled twice; the keyboard and a
 * screen reader get one control, named for the item, and the row draws its
 * focus ring (`WorkItemRow`).
 */
export function RowTitle({ item, isActive }: { item: SidebarItem; isActive: boolean }) {
  const unreadId = useId();
  return (
    <>
      <button
        type="button"
        data-row-open
        aria-describedby={item.unread ? unreadId : undefined}
        aria-current={isActive ? 'page' : undefined}
        className={cn(
          'min-w-0 flex-1 cursor-pointer truncate text-left text-list-row outline-none',
          item.unread ? 'font-semibold text-text' : 'font-normal text-text/80'
        )}
      >
        {item.name}
      </button>
      {item.unread && (
        <span className="size-1.5 shrink-0 rounded-full bg-status-running">
          <span id={unreadId} className="sr-only">
            Unread
          </span>
        </span>
      )}
    </>
  );
}

/** What a row that stands for artifacts shared alone holds: "1 artifact", "3 artifacts". */
export function ArtifactCount({ count }: { count: number }) {
  return (
    <span className="shrink-0 text-list-meta text-text-passive">
      {count} {count === 1 ? 'artifact' : 'artifacts'}
    </span>
  );
}

/** How many agents are live on a working item. */
export function RunningChip({ liveSessionCount }: { liveSessionCount: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-list-meta text-status-running">
      <Waves className="size-icon-xs" strokeWidth={1.75} />
      {liveSessionCount > 0 && <span className="tabular-nums">{liveSessionCount}</span>}
    </span>
  );
}

export function RowTime({ item }: { item: SidebarItem }) {
  return (
    <span className="shrink-0 text-list-meta tabular-nums text-text-passive">
      <RelativeTime value={item.updatedAt * 1000} compact />
    </span>
  );
}

/**
 * Why a lane has no +/−, where the count would be: Compare base = upstream on
 * a branch that has none, or a checkout git could not read. One wording for
 * the lane sub-row and a single-lane item's own row (devstation-ama).
 */
export function CompareCueText({ cue }: { cue: ItemCompareCue }) {
  if (cue.kind === 'unreadable') {
    return (
      <span className="shrink-0 text-list-meta text-status-err" title={cue.message}>
        unreadable
      </span>
    );
  }
  return (
    <span
      className="shrink-0 text-list-meta text-text-passive"
      title="Settings › Git compares against the upstream, and this branch has none"
    >
      no upstream
    </span>
  );
}

/** The one coloured word on a meta line, or a Needs You reason in its place. */
export function StatusWordText({
  status,
  reason,
}: {
  status: StatusWord | null;
  reason: string | null;
}) {
  if (reason) return <span className="text-status-warn">{reason}</span>;
  if (!status) return null;
  return <span className={statusTextClass(status.signal)}>{status.word}</span>;
}

/** Dot-separated facts, skipping the ones this row has nothing to say about. */
export function MetaFacts({ parts }: { parts: readonly React.ReactNode[] }) {
  const present = parts.filter((part) => part !== null && part !== false && part !== '');
  return (
    <>
      {present.map((part, index) => (
        <span key={index} className="flex min-w-0 items-center gap-1.5">
          {index > 0 && <span className="text-text-passive/50">·</span>}
          <span className="min-w-0 truncate">{part}</span>
        </span>
      ))}
    </>
  );
}

/**
 * The kebab and a right-click open the same menu, so the kebab re-fires the
 * row's own context-menu event at the button's position rather than owning a
 * second menu that would have to be kept in step with the first.
 */
function openRowMenu(event: React.MouseEvent<HTMLElement>) {
  event.stopPropagation();
  const row = event.currentTarget.closest('[data-sidebar-row]');
  if (!row) return;
  const { bottom, left } = event.currentTarget.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: left,
      clientY: bottom,
    })
  );
}

function RowActionsButton() {
  return (
    <button
      type="button"
      aria-label="Work item actions"
      onClick={openRowMenu}
      className="-my-1 flex size-5 shrink-0 items-center justify-center rounded text-text-muted transition-colors hover:bg-surface-inset hover:text-text"
    >
      <MoreVertical className="size-icon-sm" />
    </button>
  );
}

/** What a title line ends with, swapped for the row's actions while the row is hovered or focused. */
export function RowTrailing({ children }: { children?: ReactNode }) {
  return (
    <span className="flex shrink-0 items-center">
      <span className={cn('flex items-center gap-1.5', HIDDEN_WHILE_REVEALED)}>{children}</span>
      <span className={cn('flex', REVEALED_IN_ROW)}>
        <RowActionsButton />
      </span>
    </span>
  );
}
