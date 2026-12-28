/**
 * The agent picker of both create forms (devstation-tv8n.147), in real Chromium. The bugs these
 * catch: a trigger Tab skips, a list the arrow keys do not move in, and an Escape that leaves the
 * list open or closes the create dialog behind it.
 *
 * Only the preload bridge is supplied: two agents are installed, as main reports them.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { AgentProviderId } from '@shared/agent-provider-registry';
import { Dialog, DialogContent } from '@renderer/lib/ui/dialog';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const installed = (id: string) => ({ id, category: 'agent', status: 'available' });

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'dependencies.getAll') {
        return { claude: installed('claude'), codex: installed('codex') };
      }
      throw new Error(`the picker asked the main process for ${channel}`);
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

const { AgentPillSelector } = await import('@renderer/features/work-list/agent-pill-selector');

let picked: AgentProviderId[] = [];

function Picker() {
  const [agent, setAgent] = useState<AgentProviderId>('claude');
  return (
    <AgentPillSelector
      selected={agent}
      onSelect={(id) => {
        picked.push(id);
        setAgent(id);
      }}
    />
  );
}

function DialogWithPicker() {
  const [open, setOpen] = useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <Picker />
      </DialogContent>
    </Dialog>
  );
}

const options = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
const highlighted = () => document.activeElement?.textContent?.trim();

async function openFromKeyboard(): Promise<HTMLElement> {
  const trigger = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('button[aria-haspopup="menu"]');
    if (!found) throw new Error('the picker has no menu button');
    return found;
  });
  for (let step = 0; step < 5 && document.activeElement !== trigger; step += 1) {
    await userEvent.keyboard('{Tab}');
  }
  expect(document.activeElement).toBe(trigger);
  await userEvent.keyboard('{Enter}');
  await vi.waitFor(() => expect(options()).toHaveLength(2));
  return trigger;
}

beforeEach(() => {
  picked = [];
});
afterEach(unmountAll);

describe('AgentPillSelector by keyboard', () => {
  it('opens with Enter, moves with the arrows and picks with Enter', async () => {
    mount(<Picker />);
    const trigger = await openFromKeyboard();
    expect(trigger.getAttribute('aria-label')).toBe('Agent: Claude Code');
    const checked = options().filter((option) => option.getAttribute('aria-checked') === 'true');
    expect(checked.map((option) => option.textContent?.trim())).toEqual(['Claude Code']);

    for (let step = 0; step < 3 && highlighted() !== 'Codex'; step += 1) {
      await userEvent.keyboard('{ArrowDown}');
    }
    expect(highlighted()).toBe('Codex');
    await userEvent.keyboard('{Enter}');

    expect(picked).toEqual(['codex']);
    await vi.waitFor(() => expect(options()).toHaveLength(0));
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-label')).toBe('Agent: Codex');
  });

  it('closes with Escape, picking nothing and leaving its dialog open', async () => {
    mount(<DialogWithPicker />);
    const trigger = await openFromKeyboard();
    await userEvent.keyboard('{Escape}');

    await vi.waitFor(() => expect(options()).toHaveLength(0));
    expect(picked).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
