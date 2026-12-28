import type { CatalogSkill } from '@shared/skills/types';
import type { ConfirmActionDialogArgs } from '@renderer/lib/components/confirm-action-dialog';

/**
 * What the Uninstall confirm says (devstation-tv8n.169). Uninstall deletes
 * the skill's folder: for a skill the user made in Chord that folder is the
 * only copy, so the dialog names it and says so; a library skill can be
 * installed again.
 */
export function describeSkillUninstall(skill: CatalogSkill): ConfirmActionDialogArgs {
  if (!skill.localPath) throw new Error(`Installed skill "${skill.id}" has no folder`);
  if (skill.source === 'local') {
    return {
      title: `Delete ${skill.displayName}?`,
      description:
        `This permanently deletes ${skill.localPath} and removes the skill from your agents. ` +
        'It is not from a skill library, so it cannot be reinstalled.',
      confirmLabel: 'Delete skill',
    };
  }
  return {
    title: `Uninstall ${skill.displayName}?`,
    description:
      `This deletes ${skill.localPath} and removes the skill from your agents. ` +
      'You can reinstall it from the catalog.',
    confirmLabel: 'Uninstall',
  };
}
