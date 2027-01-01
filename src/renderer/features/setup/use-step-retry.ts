import { useState } from 'react';
import { log } from '@renderer/utils/logger';
import type { SetupStep } from './setup-steps';

/** Runs a step's check again and says while it runs. */
export function useStepRetry(step: SetupStep): { isRetrying: boolean; runRetry: () => void } {
  const [isRetrying, setIsRetrying] = useState(false);

  const retry = async () => {
    setIsRetrying(true);
    try {
      await step.retry?.();
    } catch (error) {
      // The step itself still says it could not be checked.
      log.warn(`Checking the ${step.id} setup step failed again:`, error);
    } finally {
      setIsRetrying(false);
    }
  };

  return { isRetrying, runRetry: () => void retry() };
}
