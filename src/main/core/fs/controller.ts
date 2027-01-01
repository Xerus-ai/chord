import { planEventChannel } from '@shared/events/appEvents';
import { fsWatchEventChannel } from '@shared/events/fsEvents';
import { createRPCController } from '@shared/ipc/rpc';
import { err, ok } from '@shared/result';
import type { Workspace } from '@main/core/workspaces/workspace';
import { onLaneRegistered, resolveWorkspace } from '@main/core/worktrees/workspace-bridge';
import { events } from '@main/lib/events';
import { filesArgSchemas } from './controller-args';
import {
  FileSystemErrorCodes,
  type FileWatcher,
  type ListOptions,
  type SearchOptions,
} from './types';

// One watcher per (projectId, workspaceId) pair, shared across all consumers via labels.
// Local: single recursive @parcel/watcher subscription — update() is a no-op.
// SSH:   poll-based — update() receives the union of all labels' paths to poll.
const watcherRegistry = new Map<string, FileWatcher>();
// Per-label path groups, keyed by `${projectId}::${workspaceId}` → label → paths.
// Paths are forwarded to update() for SSH compatibility; local ignores them.
const watcherLabeledPaths = new Map<string, Map<string, string[]>>();

/** The union of what every label asked to watch; null when nobody does. */
function askedPaths(key: string): string[] | null {
  const groups = watcherLabeledPaths.get(key);
  return groups?.size ? [...new Set([...groups.values()].flat())] : null;
}

function startWatcher(key: string, projectId: string, workspace: Workspace, paths: string[]): void {
  const watcher = workspace.fs.watch?.((evts) => {
    events.emit(fsWatchEventChannel, { projectId, workspaceId: workspace.id, events: evts });
  });
  if (!watcher) return;
  watcher.update(paths);
  watcherRegistry.set(key, watcher);
}

// A panel asks for its watch once, when it opens. One asked for while the lane could not be
// registered starts here, and one from before a release moves to the lane's new workspace.
onLaneRegistered((worktreeId, workspace) => {
  for (const key of watcherLabeledPaths.keys()) {
    const paths = askedPaths(key);
    if (!key.endsWith(`::${worktreeId}`) || !paths) continue;
    const projectId = key.slice(0, -`::${worktreeId}`.length);
    watcherRegistry.get(key)?.close();
    watcherRegistry.delete(key);
    startWatcher(key, projectId, workspace, paths);
  }
});

const handlers = {
  listFiles: async (
    projectId: string,
    workspaceId: string,
    dirPath: string,
    options?: ListOptions
  ) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    try {
      const result = await env.fs.list(dirPath, options);
      return ok(result);
    } catch (e) {
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  readFile: async (projectId: string, workspaceId: string, filePath: string, maxBytes?: number) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    try {
      const result = await env.fs.read(filePath, maxBytes);
      return ok(result);
    } catch (e) {
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  writeFile: async (projectId: string, workspaceId: string, filePath: string, content: string) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    try {
      const result = await env.fs.write(filePath, content);
      return ok(result);
    } catch (e) {
      if (
        e instanceof Error &&
        (e as unknown as { code?: string }).code === FileSystemErrorCodes.PERMISSION_DENIED
      ) {
        events.emit(planEventChannel, {
          type: 'write_blocked' as const,
          root: projectId,
          relPath: filePath,
          message: e.message,
        });
      }
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  removeFile: async (projectId: string, workspaceId: string, filePath: string) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    if (!env.fs.remove) {
      return err({
        type: 'fs_error' as const,
        message: 'remove not supported by this filesystem',
      });
    }

    try {
      const result = await env.fs.remove(filePath);
      return ok(result);
    } catch (e) {
      if (
        e instanceof Error &&
        (e as unknown as { code?: string }).code === FileSystemErrorCodes.PERMISSION_DENIED
      ) {
        events.emit(planEventChannel, {
          type: 'remove_blocked' as const,
          root: projectId,
          relPath: filePath,
          message: e.message,
        });
      }
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  readImage: async (projectId: string, workspaceId: string, filePath: string) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    if (!env.fs.readImage) {
      return err({
        type: 'fs_error' as const,
        message: 'readImage not supported by this filesystem',
      });
    }

    try {
      const result = await env.fs.readImage(filePath);
      return ok(result);
    } catch (e) {
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  searchFiles: async (
    projectId: string,
    workspaceId: string,
    query: string,
    options?: SearchOptions
  ) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    try {
      const result = await env.fs.search(query, options);
      return ok(result);
    } catch (e) {
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  statFile: async (projectId: string, workspaceId: string, filePath: string) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    try {
      const entry = await env.fs.stat(filePath);
      return ok({ entry });
    } catch (e) {
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  fileExists: async (projectId: string, workspaceId: string, filePath: string) => {
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    const env = lane.data;

    try {
      const exists = await env.fs.exists(filePath);
      return ok({ exists });
    } catch (e) {
      return err({ type: 'fs_error' as const, message: String(e) });
    }
  },

  watchSetPaths: async (
    projectId: string,
    workspaceId: string,
    paths: string[],
    label = 'default'
  ) => {
    // Asked for before the lane is waited for, so a watchStop that comes
    // meanwhile takes it back: a watcher nobody stops keeps the folder open.
    const key = `${projectId}::${workspaceId}`;
    const asked = watcherLabeledPaths.get(key) ?? new Map<string, string[]>();
    asked.set(label, paths);
    watcherLabeledPaths.set(key, asked);

    // Refused, it stays asked for: `onLaneRegistered` below starts it once it can.
    const lane = await resolveWorkspace(workspaceId);
    if (!lane.success) return lane;
    if (!lane.data.fs.watch) return ok({ supported: false as const });
    const union = askedPaths(key);
    if (!union) return ok({ supported: true as const });

    const existing = watcherRegistry.get(key);
    if (existing) existing.update(union);
    else startWatcher(key, projectId, lane.data, union);
    return ok({ supported: true as const });
  },

  watchStop: async (projectId: string, workspaceId: string, label = 'default') => {
    const key = `${projectId}::${workspaceId}`;
    const groups = watcherLabeledPaths.get(key);
    groups?.delete(label);

    if (!groups?.size) {
      watcherLabeledPaths.delete(key);
      watcherRegistry.get(key)?.close();
      watcherRegistry.delete(key);
    } else {
      watcherRegistry.get(key)?.update(askedPaths(key) ?? []);
    }
    return ok({});
  },
};

export const filesController = createRPCController(handlers, filesArgSchemas);
