import { createRPCController } from '@/shared/ipc/rpc';
import { getDetectedAgents, listProviderCommands } from '@main/core/skills/agent-commands';
import { skillsService } from '@main/core/skills/SkillsService';
import { findWorktreeRow, getPrimaryWorktreeRow } from '@main/core/worktrees/worktree-lookup';
import { log } from '@main/lib/logger';
import { skillsArgSchemas } from './controller-args';

const handlers = {
  getCatalog: async () => {
    try {
      const catalog = await skillsService.getCatalogIndex();
      return { success: true, data: catalog };
    } catch (error) {
      log.error('Failed to get skills catalog:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  refreshCatalog: async () => {
    try {
      const catalog = await skillsService.refreshCatalog();
      return { success: true, data: catalog };
    } catch (error) {
      log.error('Failed to refresh skills catalog:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  install: async (args: { skillId: string }) => {
    try {
      const skill = await skillsService.installSkill(args.skillId);
      return { success: true, data: skill };
    } catch (error) {
      log.error('Failed to install skill:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  uninstall: async (args: { skillId: string }) => {
    try {
      await skillsService.uninstallSkill(args.skillId);
      return { success: true };
    } catch (error) {
      log.error('Failed to uninstall skill:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  getDetail: async (args: { skillId: string }) => {
    try {
      const skill = await skillsService.getSkillDetail(args.skillId);
      return { success: true, data: skill };
    } catch (error) {
      log.error('Failed to get skill detail:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  listProviderCommands: async (args: {
    providerId: string;
    workItemId?: string;
    worktreeId?: string;
  }) => {
    try {
      let repoPath: string | undefined;
      if (args.worktreeId) {
        repoPath = findWorktreeRow(args.worktreeId)?.path;
      } else if (args.workItemId) {
        repoPath = getPrimaryWorktreeRow(args.workItemId).path;
      }
      const commands = await listProviderCommands(args.providerId, repoPath);
      return { success: true as const, data: commands };
    } catch (error) {
      log.error('Failed to list provider commands:', error);
      return {
        success: false as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },

  getDetectedAgents: async () => {
    try {
      const agents = await getDetectedAgents();
      return { success: true, data: agents };
    } catch (error) {
      log.error('Failed to detect agents:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  create: async (args: { name: string; description: string; content?: string }) => {
    try {
      const skill = await skillsService.createSkill(args.name, args.description, args.content);
      return { success: true, data: skill };
    } catch (error) {
      log.error('Failed to create skill:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};

export const skillsController = createRPCController(handlers, skillsArgSchemas);
