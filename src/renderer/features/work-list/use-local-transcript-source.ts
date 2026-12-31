import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useWatchArtifactSourceDrift } from '@renderer/features/artifacts/use-artifact-source-drift';
import { invalidateWorkItemArtifacts } from '@renderer/features/artifacts/use-work-item-artifacts';
import { artifactPathTab } from './center-tab';
import { openCenterTab, type OpenTabOptions } from './center-tabs-store';
import { useWorkItemSource } from './work-item-source';

/**
 * How the owner's transcript opens an artifact chip: in the owner's layout
 * (refetching the local list, so a fresh artifact's tab is never judged
 * deleted). Also keeps the drift watcher, which measures artifacts against
 * files on this machine.
 */
export function useLocalTranscriptSource(workItemId: string, workspaceRoot: string | null) {
  const queryClient = useQueryClient();
  const { layoutKey } = useWorkItemSource();
  useWatchArtifactSourceDrift(workspaceRoot ? workItemId : null);
  return useCallback(
    (artifactId: string, title: string, options?: OpenTabOptions) => {
      openCenterTab(layoutKey, artifactPathTab(artifactId, title), options);
      void invalidateWorkItemArtifacts(queryClient, workItemId);
    },
    [queryClient, layoutKey, workItemId]
  );
}
