import { z } from 'zod';
import { createRPCController } from '@shared/ipc/rpc';
import { editorBufferService } from './editor-buffer-service';

export const editorBufferController = createRPCController(
  {
    saveBuffer: (projectId: string, workspaceId: string, filePath: string, content: string) =>
      editorBufferService.saveBuffer(projectId, workspaceId, filePath, content),

    clearBuffer: (projectId: string, workspaceId: string, filePath: string) =>
      editorBufferService.clearBuffer(projectId, workspaceId, filePath),

    listBuffers: (projectId: string, workspaceId: string) =>
      editorBufferService.listBuffers(projectId, workspaceId),
  },
  {
    saveBuffer: z.tuple([z.string(), z.string(), z.string(), z.string()]),
    clearBuffer: z.tuple([z.string(), z.string(), z.string()]),
    listBuffers: z.tuple([z.string(), z.string()]),
  }
);
