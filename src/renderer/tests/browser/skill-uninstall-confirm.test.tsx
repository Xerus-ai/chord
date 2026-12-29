/**
 * Uninstall in the skill detail modal asks first (devstation-tv8n.169). A
 * skill the user created in Chord (source 'local') lives only in its folder,
 * and uninstall deletes that folder, so one click must not delete it: the
 * click opens the shared confirm dialog, which names the folder, and only
 * confirming it uninstalls. A library skill's confirm says
 * what a reinstall brings back.
 *
 * Only the Electron preload bridge is supplied: each test says what the main
 * process answers; any other call fails the test.
 */
import { QueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { CatalogSkill } from '@shared/skills/types';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

let answers: Record<string, () => unknown> = {};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      const answer = answers[channel];
      if (!answer) throw new Error(`the skills UI asked the main process for ${channel}`);
      return answer();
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
const { default: SkillsView } = await import('@renderer/features/skills/components/SkillsView');
const { ThemeContext } = await import('@renderer/lib/providers/theme-provider');

afterEach(() => {
  useModalStore.getState().closeModal();
  unmountAll();
});

function installedSkill(
  source: CatalogSkill['source'],
  localPath: string,
  managedPath: string | undefined = localPath
): CatalogSkill {
  return {
    id: 'my-notes',
    displayName: 'my-notes',
    description: 'Notes I wrote',
    source,
    frontmatter: { name: 'my-notes', description: 'Notes I wrote' },
    installed: true,
    localPath,
    managedPath,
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
  answers = { 'skills.getDetail': () => ({ success: true, data: skill }) };
  render(<OpenSkillDetail skill={skill} uninstalled={uninstalled} />);
}

function render(screen: ReactNode): void {
  mount(
    /* The app's dark theme, fixed: the icons and markdown read it. */
    <ThemeContext.Provider value={darkTheme}>
      <ModalProvider>
        <ModalRenderer />
        {screen}
      </ModalProvider>
    </ThemeContext.Provider>,
    new QueryClient({ defaultOptions: { queries: { retry: false } } })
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
    const folder = 'C:\\Users\\someone-with-a-long-name\\.agentskills\\' + 'n'.repeat(64);
    const uninstalled: string[] = [];
    renderSkillDetail(installedSkill('local', folder), uninstalled);

    await userEvent.click(await findButton('Uninstall'));

    const confirm = await findButton('Delete skill');
    expect(uninstalled).toEqual([]);
    expect(useModalStore.getState().activeModalId).toBe('confirmActionModal');
    expect(dialogText()).toContain(folder);
    expect(dialogText()).toMatch(/cannot be reinstalled/);
    expect(dialogText()).toMatch(/copy an agent keeps in its own folder stays/);

    // A long path wraps inside the dialog instead of running past its edge.
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);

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

  it('asks before uninstalling a library skill and says its own changes are not kept', async () => {
    const uninstalled: string[] = [];
    renderSkillDetail(installedSkill('anthropic', '/home/me/.agentskills/pdf'), uninstalled);

    await userEvent.click(await findButton('Uninstall'));

    await findButton('Uninstall');
    expect(useModalStore.getState().activeModalId).toBe('confirmActionModal');
    expect(uninstalled).toEqual([]);
    expect(dialogText()).toContain('/home/me/.agentskills/pdf');
    expect(dialogText()).toMatch(/library version again, but not any changes/);
  });

  it('names the link in ~/.agentskills, not the folder it points to', async () => {
    const linked = installedSkill('local', '/home/me/dev/notes', '/home/me/.agentskills/notes');
    renderSkillDetail(linked, []);

    await userEvent.click(await findButton('Uninstall'));

    await findButton('Delete skill');
    expect(dialogText()).toContain('/home/me/.agentskills/notes');
    expect(dialogText()).not.toContain('/home/me/dev/notes');
  });

  it('offers no Uninstall for a skill Chord did not install, and says where it lives', async () => {
    const theirs = {
      ...installedSkill('local', '/home/me/.claude/skills/theirs'),
      managedPath: undefined,
    };
    renderSkillDetail(theirs, []);

    await findButton('Close');

    expect(dialogText()).toContain('Its files are in /home/me/.claude/skills/theirs');
    expect(dialogText()).not.toContain('Uninstall');
  });

  it('offers Install when an uninstalled library skill is reopened offline', async () => {
    const installed = installedSkill('anthropic', '/home/me/.agentskills/my-notes');
    let current: CatalogSkill = installed;
    answers = {
      'skills.getCatalog': () => ({
        success: true,
        data: { version: 2, lastUpdated: '', skills: [current] },
      }),
      'skills.getDetail': () =>
        current.installed ? { success: true, data: current } : { success: false, error: 'offline' },
      'skills.uninstall': () => {
        const { localPath: _path, managedPath: _managed, skillMdContent: _md, ...rest } = installed;
        current = { ...rest, installed: false };
        return { success: true };
      },
      'telemetry.capture': () => ({ success: true }),
    };
    render(<SkillsView />);
    const openCard = async () => {
      await expect
        .poll(() => document.body.querySelector('h3.truncate')?.textContent)
        .toBe('my-notes');
      await userEvent.click(document.body.querySelector<HTMLElement>('h3.truncate')!);
    };

    await openCard();
    await userEvent.click(await findButton('Uninstall'));
    await expect.poll(dialogText).toMatch(/This deletes/);
    await userEvent.click(await findButton('Uninstall'));
    await expect.poll(() => document.body.textContent).toMatch(/Recommended/);
    await openCard();

    await expect.poll(dialogText).toMatch(/offline/);
    await findButton('Install');
    expect(dialogText()).not.toContain('Uninstall');
  });
});
