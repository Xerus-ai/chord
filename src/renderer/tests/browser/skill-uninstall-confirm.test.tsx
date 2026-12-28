/**
 * Uninstall in the skill detail modal asks first (devstation-tv8n.169). A
 * skill the user created in Chord (source 'local') lives only in its folder,
 * and uninstall deletes that folder, so one click must not delete it: the
 * click opens the shared confirm dialog, which names the folder, and only
 * confirming it uninstalls. A catalog skill's confirm says it can be
 * reinstalled.
 *
 * Only the Electron preload bridge is supplied: the modal asks the main
 * process for the skill's detail, answered with the skill itself; any other
 * call fails the test.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { CatalogSkill } from '@shared/skills/types';
import '@renderer/index.css';

let detail: CatalogSkill | null = null;

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'skills.getDetail') return { success: true, data: detail };
      throw new Error(`the skill modal asked the main process for ${channel}`);
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

document.documentElement.classList.add('chord-dark');

const { ModalProvider, useModalContext } = await import('@renderer/lib/modal/modal-provider');
const { ModalRenderer } = await import('@renderer/lib/modal/modal-renderer');
const { useModalStore } = await import('@renderer/lib/modal/modal-store');
const { ThemeContext } = await import('@renderer/lib/providers/theme-provider');

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  useModalStore.getState().closeModal();
  root?.unmount();
  root = null;
  host?.remove();
  host = null;
});

function installedSkill(source: CatalogSkill['source'], localPath: string): CatalogSkill {
  return {
    id: 'my-notes',
    displayName: 'my-notes',
    description: 'Notes I wrote',
    source,
    frontmatter: { name: 'my-notes', description: 'Notes I wrote' },
    installed: true,
    localPath,
    skillMdContent: '---\nname: my-notes\ndescription: Notes I wrote\n---\n\n# Notes\n',
  };
}

const darkTheme = {
  theme: 'chord-dark' as const,
  setTheme: () => {},
  toggleTheme: () => {},
  effectiveTheme: 'chord-dark' as const,
};

/** Opens the detail modal the way Settings -> Skills does, once mounted. */
function OpenSkillDetail({ skill, uninstalled }: { skill: CatalogSkill; uninstalled: string[] }) {
  const { showModal } = useModalContext();
  useEffect(() => {
    showModal('skillDetailModal', {
      skill,
      onInstall: async () => true,
      onUninstall: async (skillId: string) => {
        uninstalled.push(skillId);
        return true;
      },
    });
  }, [showModal, skill, uninstalled]);
  return null;
}

function renderSkillDetail(skill: CatalogSkill, uninstalled: string[]): void {
  detail = skill;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  flushSync(() =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        {/* The app's dark theme, fixed: the icons and markdown read it. */}
        <ThemeContext.Provider value={darkTheme}>
          <ModalProvider>
            <ModalRenderer />
            <OpenSkillDetail skill={skill} uninstalled={uninstalled} />
          </ModalProvider>
        </ThemeContext.Provider>
      </QueryClientProvider>
    )
  );
}

/** A button's label, without the shortcut hint a confirm button shows beside it. */
function buttonLabel(button: HTMLElement): string {
  const label = button.cloneNode(true) as HTMLElement;
  label.querySelectorAll('[data-slot="kbd-group"]').forEach((hint) => hint.remove());
  return label.textContent?.trim() ?? '';
}

/** The open dialog's button with this label; the dialog renders in a portal on body. */
async function findButton(name: string): Promise<HTMLElement> {
  let found: HTMLElement | undefined;
  await expect
    .poll(() => {
      found = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
        (element) => buttonLabel(element) === name
      );
      return found !== undefined;
    })
    .toBe(true);
  return found!;
}

const dialogText = () => document.body.querySelector('[role="dialog"]')?.textContent ?? '';

describe('skill detail Uninstall', () => {
  it('asks before deleting a local skill, naming its folder, and deletes only on confirm', async () => {
    const folder = 'C:\\Users\\me\\.agentskills\\my-notes';
    const uninstalled: string[] = [];
    renderSkillDetail(installedSkill('local', folder), uninstalled);

    await userEvent.click(await findButton('Uninstall'));

    const confirm = await findButton('Delete skill');
    expect(uninstalled).toEqual([]);
    expect(useModalStore.getState().activeModalId).toBe('confirmActionModal');
    expect(dialogText()).toContain(folder);
    expect(dialogText()).toMatch(/cannot be reinstalled/);

    await userEvent.click(confirm);
    await expect.poll(() => uninstalled).toEqual(['my-notes']);
  });

  it('cancelling the confirm deletes nothing', async () => {
    const uninstalled: string[] = [];
    renderSkillDetail(installedSkill('local', '/home/me/.agentskills/my-notes'), uninstalled);

    await userEvent.click(await findButton('Uninstall'));
    await userEvent.click(await findButton('Cancel'));

    await expect.poll(() => useModalStore.getState().isOpen).toBe(false);
    expect(uninstalled).toEqual([]);
  });

  it('asks before uninstalling a catalog skill and says it can be reinstalled', async () => {
    const uninstalled: string[] = [];
    renderSkillDetail(installedSkill('anthropic', '/home/me/.agentskills/pdf'), uninstalled);

    await userEvent.click(await findButton('Uninstall'));

    await findButton('Uninstall');
    expect(useModalStore.getState().activeModalId).toBe('confirmActionModal');
    expect(uninstalled).toEqual([]);
    expect(dialogText()).toMatch(/reinstall it from the catalog/);
  });
});
