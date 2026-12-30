import type { LaneSetupStatus } from '@shared/events/workItemEvents';
import type { CheckoutOrigin } from '@shared/worktree-sources';

/**
 * What every screen that lists a lane's setup calls its state (the Run tab,
 * Repo › Run & test). `untracked`: the lane is from before setup was recorded.
 * `adopted`: a `skipped` setup of a checkout the user adopted. Chord never runs
 * one on its own, so the name does not say the user chose Don't run.
 */
const SETUP_STATUS_LABEL: Record<LaneSetupStatus | 'untracked' | 'adopted', string> = {
  pending: 'Waiting to start',
  running: 'Running…',
  ok: 'Done',
  failed: 'Failed',
  skipped: "Skipped — you chose Don't run",
  untracked: 'Not tracked for this lane',
  adopted: 'Adopted — setup not run',
};

export function describeSetupStatus(lane: {
  setupStatus: LaneSetupStatus | null;
  checkoutOrigin: CheckoutOrigin;
}): string {
  if (lane.setupStatus === 'skipped' && lane.checkoutOrigin === 'adopted') {
    return SETUP_STATUS_LABEL.adopted;
  }
  return SETUP_STATUS_LABEL[lane.setupStatus ?? 'untracked'];
}
