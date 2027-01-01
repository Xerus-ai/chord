import { cn } from '@renderer/utils/utils';

/**
 * A live session's title in its sidebar row, which may show only where it differs from its
 * neighbours' (`labelLaneSessions`). A screen reader gets the full title, as the tooltip does; it
 * is part of the row's content, so the row's agent and time stay in its name too.
 */
export function SessionRowTitle({
  label,
  shownLabel,
  className,
}: {
  label: string;
  shownLabel: string;
  className?: string;
}) {
  return (
    <span className={cn('relative min-w-0 flex-1 truncate', className)} title={label}>
      {shownLabel === label ? (
        label
      ) : (
        <>
          <span aria-hidden>{shownLabel}</span>
          <span className="sr-only">{label}</span>
        </>
      )}
    </span>
  );
}
