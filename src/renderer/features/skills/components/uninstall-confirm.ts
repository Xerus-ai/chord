import type { CatalogSkill } from '@shared/skills/types';
import type { ConfirmActionDialogArgs } from '@renderer/lib/components/confirm-action-dialog';

/**
 * What the Uninstall confirm says (devstation-tv8n.169). Uninstall deletes the
 * skill's folder. A local skill cannot be installed again. A skill listed under a
 * library may still hold the user's own text (edited, or created under a name
 * the library also uses), so only the library's version is promised back.
 */
export function describeSkillUninstall(
  skill: CatalogSkill,
  managedPath: string
): ConfirmActionDialogArgs {
  if (skill.source === 'local') {
    return {
      title: `Delete ${skill.displayName}?`,
      description:
        `This permanently deletes ${managedPath} and removes Chord's links to it from your agents. ` +
        'A copy an agent keeps in its own folder stays. ' +
        'This skill is not from a skill library, so it cannot be reinstalled.',
      confirmLabel: 'Delete skill',
    };
  }
  return {
    title: `Uninstall ${skill.displayName}?`,
    description:
      `This deletes ${managedPath} and removes Chord's links to it from your agents. ` +
      'A copy an agent keeps in its own folder stays. ' +
      'You can install the library version again, but not any changes made in that folder.',
    confirmLabel: 'Uninstall',
  };
}
