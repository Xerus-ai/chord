import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import {
  listOpenSteps,
  type SetupStep,
  type SetupStepId,
} from '@renderer/features/setup/setup-steps';
import { FOCUS_RING } from '@renderer/lib/ui/focus-ring';
import { cn } from '@renderer/utils/utils';

const ACTION_LABELS: Record<SetupStepId, string> = {
  workspace: 'Name it',
  agent: 'Set up',
  github: 'Connect',
  repository: 'Add',
  invite: 'Invite',
  session: 'Create',
};

/**
 * What onboarding left open, under the names it used there, each with the way
 * to finish it. A finished step leaves the list, and the list leaves with the
 * last one.
 */
export function SetupChecklist({
  steps,
  onAction,
}: {
  steps: SetupStep[];
  onAction: (id: SetupStepId) => void;
}) {
  const open = listOpenSteps(steps);
  if (open.length === 0) return null;

  return (
    <section className="animate-fade-up mb-7" style={{ animationDelay: '240ms' }}>
      <div className="mb-1.5 flex h-6 items-center gap-1.5">
        <h2 id="setup-checklist" className="section-header">
          Get set up
        </h2>
        <span className="section-header tabular-nums font-medium">{open.length}</span>
      </div>
      <ul aria-labelledby="setup-checklist">
        {open.map((step) => (
          <ChecklistItem key={step.id} step={step} onAction={() => onAction(step.id)} />
        ))}
      </ul>
    </section>
  );
}

function ChecklistItem({ step, onAction }: { step: SetupStep; onAction: () => void }) {
  const unknown = step.state === 'unknown';
  const [isRetrying, setIsRetrying] = useState(false);
  const titleId = `setup-step-${step.id}`;

  const handleRetry = async () => {
    setIsRetrying(true);
    try {
      await step.retry?.();
    } finally {
      setIsRetrying(false);
    }
  };

  return (
    <li className="flex min-h-9 items-center gap-3 rounded-lg px-3 py-1.5 transition-colors hover:bg-surface-hover">
      {unknown ? (
        <AlertTriangle className="size-4 shrink-0 text-status-err" />
      ) : (
        <span className="size-4 shrink-0 rounded-full border-[1.5px] border-border-strong" />
      )}
      <div className="min-w-0 flex-1">
        <span id={titleId} data-step-title className="text-body tracking-body text-text-muted">
          {step.title}
        </span>
        {step.note && (
          <p
            className={cn(
              'mt-0.5 break-words text-tiny tracking-tiny',
              unknown ? 'text-status-err' : 'text-text-passive'
            )}
          >
            {step.note}
          </p>
        )}
      </div>
      <button
        type="button"
        aria-describedby={titleId}
        disabled={isRetrying}
        onClick={() => (unknown ? void handleRetry() : onAction())}
        className={cn(
          'h-6 shrink-0 whitespace-nowrap rounded-md border border-border px-2.5 text-tiny tracking-tiny font-medium text-text-muted transition-colors hover:bg-surface-hover hover:text-text disabled:cursor-default disabled:text-text-disabled',
          FOCUS_RING
        )}
      >
        {isRetrying ? 'Checking…' : unknown ? 'Retry' : ACTION_LABELS[step.id]}
      </button>
    </li>
  );
}
