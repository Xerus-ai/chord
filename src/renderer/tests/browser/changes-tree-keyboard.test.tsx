/**
 * The Changes tree's per-file actions by keyboard (devstation-tv8n.197), in real Chromium. The
 * bugs these catch: Stage, Unstage or Discard rendered only under a mouse pointer, or focused while
 * nothing on screen shows it.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { GitChange } from '@shared/git';
import '@renderer/index.css';
import { Popover, PopoverContent } from '@renderer/lib/ui/popover';
import { mount, unmountAll } from './mount';

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      throw new Error(`the tree asked the main process for ${channel}`);
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

const { ChangesTreeView } = await import(
  '@renderer/features/right-rail/source-control/changes-tree-view'
);
const { ModalProvider } = await import('@renderer/lib/modal/modal-provider');
const { ModalRenderer } = await import('@renderer/lib/modal/modal-renderer');
const { useModalStore } = await import('@renderer/lib/modal/modal-store');

let calls: string[] = [];

const change = (path: string): GitChange => ({
  path,
  status: 'modified',
  additions: 1,
  deletions: 0,
});

function renderTree(): HTMLElement {
  return mount(
    <ModalProvider>
      <div style={{ width: 320 }}>
        <ChangesTreeView
          changes={{
            staged: [change('b.ts')],
            unstaged: [change('a.ts')],
            conflicts: [],
            untracked: [],
          }}
          groupOrder="changes"
          viewers={[]}
          selectedFile={null}
          onOpenDiff={(path) => calls.push(`open:${path}`)}
          actions={{
            busy: false,
            onStage: (path) => calls.push(`stage:${path}`),
            onUnstage: (path) => calls.push(`unstage:${path}`),
            onDiscard: (path) => calls.push(`discard:${path}`),
          }}
        />
      </div>
    </ModalProvider>
  );
}

/** A worktree whose stage takes a moment, like git's: busy first, then the file changes group. */
function StagingTree({
  order = 'changes',
  files = ['a.ts', 'b.ts'],
  discardMs = 0,
  gitIsDone,
}: {
  order?: 'changes' | 'staged';
  files?: string[];
  discardMs?: number;
  /** What a stage waits for beside its 50 ms, for a test that acts while git still works. */
  gitIsDone?: Promise<void>;
}) {
  const [unstaged, setUnstaged] = useState(files);
  const [staged, setStaged] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const stage = async (path: string) => {
    calls.push(`stage:${path}`);
    setBusy(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await gitIsDone;
    setUnstaged((paths) => paths.filter((other) => other !== path));
    setStaged((paths) => [...paths, path]);
    setBusy(false);
  };
  const discard = async (path: string) => {
    calls.push(`discard:${path}`);
    if (discardMs > 0) await new Promise((resolve) => setTimeout(resolve, discardMs));
    setUnstaged((paths) => paths.filter((other) => other !== path));
  };
  return (
    <ChangesTreeView
      changes={{
        staged: staged.map(change),
        unstaged: unstaged.map(change),
        conflicts: [],
        untracked: [],
      }}
      groupOrder={order}
      viewers={[]}
      selectedFile={null}
      onOpenDiff={() => {}}
      actions={{
        busy,
        onStage: (path) => void stage(path),
        onUnstage: () => {},
        onDiscard: (path) => void discard(path),
      }}
    />
  );
}

/** What a screen reader would call the focused control: its aria-label, else its text. */
function focusedName(): string {
  const focused = document.activeElement;
  if (!focused || focused === document.body) return '(nothing)';
  return focused.getAttribute('aria-label') ?? focused.textContent?.trim() ?? '';
}

/** Every control Tab stops at, in order. */
async function tabOrder(count: number): Promise<string[]> {
  const order: string[] = [];
  for (let step = 0; step < count; step += 1) {
    await userEvent.keyboard('{Tab}');
    order.push(focusedName());
  }
  return order;
}

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  useModalStore.getState().closeModal();
  unmountAll();
});

describe('Changes tree by keyboard', () => {
  it('puts a file’s actions in the tab order right after the file', async () => {
    renderTree();
    expect(await tabOrder(8)).toEqual([
      'CHANGES1',
      'a.ts',
      'Discard changes to a.ts',
      'Stage a.ts',
      'STAGED1',
      'b.ts',
      'Discard changes to b.ts',
      'Unstage b.ts',
    ]);
  });

  it('stages, visibly, from the focused action', async () => {
    renderTree();
    await tabOrder(4);
    const stage = document.activeElement as HTMLElement;
    // A focused control nobody can see is no better than one that is not there.
    expect(stage.checkVisibility({ opacityProperty: true })).toBe(true);
    expect(stage.getBoundingClientRect().width).toBeGreaterThan(12);
    await userEvent.keyboard('{Enter}');
    expect(calls).toEqual(['stage:a.ts']);
  });

  for (const order of ['changes', 'staged'] as const) {
    it(`moves focus on to the next file once one is staged (${order} first)`, async () => {
      let finishGit = () => {};
      const gitIsDone = new Promise<void>((resolve) => (finishGit = resolve));
      mount(
        <ModalProvider>
          <StagingTree order={order} gitIsDone={gitIsDone} />
        </ModalProvider>
      );
      await tabOrder(4);
      await userEvent.keyboard('{Enter}');
      // Still on the button while git works, and a second press does nothing.
      expect(focusedName()).toBe('Stage a.ts');
      await userEvent.keyboard('{Enter}');
      finishGit();
      await expect.poll(focusedName).toBe('b.ts');
      expect(calls).toEqual(['stage:a.ts']);

      // The last file of the group: focus goes to what is left, never to nothing.
      await tabOrder(2);
      await userEvent.keyboard('{Enter}');
      await expect.poll(() => calls).toEqual(['stage:a.ts', 'stage:b.ts']);
      await expect.poll(focusedName).toMatch(/^(STAGED2|a\.ts)$/);
    });
  }

  it('keeps focus in the tree when the only changed file is staged', async () => {
    mount(
      <ModalProvider>
        <StagingTree files={['a.ts']} />
      </ModalProvider>
    );
    await tabOrder(4);
    await userEvent.keyboard('{Enter}');
    await expect.poll(focusedName).toBe('STAGED1');
  });

  // Git can finish before the confirm dialog has faded out, or well after.
  for (const discardMs of [0, 40, 400]) {
    it(`moves focus on to the next file once one is discarded in ${discardMs}ms`, async () => {
      mount(
        <ModalProvider>
          <StagingTree discardMs={discardMs} />
          <ModalRenderer />
        </ModalProvider>
      );
      await tabOrder(3);
      await userEvent.keyboard('{Enter}');
      await expect.poll(() => document.querySelector('[role="dialog"]')).not.toBeNull();
      // Its label ends in the shortcut, "Discard" then the keys.
      const onConfirm = () =>
        document.activeElement?.closest('[role="dialog"]') && focusedName().startsWith('Discard');
      for (let step = 0; step < 4 && !onConfirm(); step += 1) {
        await userEvent.keyboard('{Tab}');
      }
      await userEvent.keyboard('{Enter}');
      await expect.poll(() => calls).toEqual(['discard:a.ts']);
      await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
      await expect.poll(focusedName).toBe('b.ts');
    });
  }

  it('leaves focus in a popover the user opened meanwhile', async () => {
    const view = mount(
      <ModalProvider>
        <StagingTree />
        <Popover open>
          <PopoverContent>
            <textarea aria-label="Commit message" />
          </PopoverContent>
        </Popover>
      </ModalProvider>
    );
    const message = await vi.waitFor(() => {
      const found = document.querySelector('textarea');
      if (!found) throw new Error('the popover has not opened');
      return found;
    });
    view.querySelector<HTMLElement>('[aria-label="Stage a.ts"]')!.click();
    message.focus();
    await expect.poll(() => view.textContent).toContain('STAGED1');
    expect(focusedName()).toBe('Commit message');
  });

  it('unstages from the focused action', async () => {
    renderTree();
    await tabOrder(8);
    await userEvent.keyboard('{Enter}');
    expect(calls).toEqual(['unstage:b.ts']);
  });

  it('asks before discarding from the focused action', async () => {
    renderTree();
    await tabOrder(3);
    await userEvent.keyboard('{Enter}');
    expect(calls).toEqual([]);
    expect(useModalStore.getState().activeModalId).toBe('confirmActionModal');
  });
});
