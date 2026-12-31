import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useWatchArtifactSourceDrift } from '@renderer/features/artifacts/use-artifact-source-drift';
import { invalidateWorkItemArtifacts } from '@renderer/features/artifacts/use-work-item-artifacts';
import { artifactPathTab } from './center-tab';
import { openCenterTab, type OpenTabOptions } from './center-tabs-store';
import { useTurnHistory } from './use-turn-history';
import { useWorkItemSource } from './work-item-source';

/**
 * The owner's transcript parts: artifact chips open in the owner's layout
 * (refetching the local list, so a fresh artifact's tab is never judged
 * deleted), turn checkpoints, and the drift watcher, which measures artifacts
 * against files on this machine.
 */
export function useLocalTranscriptSource(workItemId: string, workspaceRoot: string | null) {
  const queryClient = useQueryClient();
  const { layoutKey } = useWorkItemSource();
  const checkpoints = useTurnHistory(workItemId);
  useWatchArtifactSourceDrift(workspaceRoot ? workItemId : null);
  const onOpenArtifact = useCallback(
    (artifactId: string, title: string, options?: OpenTabOptions) => {
      openCenterTab(layoutKey, artifactPathTab(artifactId, title), options);
      void invalidateWorkItemArtifacts(queryClient, workItemId);
    },
    [queryClient, layoutKey, workItemId]
  );
  return { onOpenArtifact, checkpoints };
}
