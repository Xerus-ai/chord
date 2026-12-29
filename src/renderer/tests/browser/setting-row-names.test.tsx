/**
 * Every switch and select in a settings row is named by the row's title and described by its text
 * (devstation-tv8n.184), read through Chromium's accessibility names. The bug this catches: a row
 * whose title is only near its control, so a screen reader says "switch, on" and nothing else.
 *
 * Only the preload bridge is supplied, answering as main does for a fresh profile with Claude Code
 * installed; the team policy is seeded into the query cache, where the sync server's answer goes.
 */
import { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const SETTINGS: Record<string, unknown> = {
  notifications: {
    enabled: true,
    sound: true,
    osNotifications: true,
    soundFocusMode: 'always',
  },
  artifacts: { enabled: true, confirmDeleteShared: true, preferredFormat: 'best-fit' },
  terminal: { fontFamily: '', autoCopyOnSelection: false },
  agentDefaultPermissionModes: {},
  defaultAgent: 'claude',
  theme: null,
};

const ANSWERS: Record<string, (arg: string) => unknown> = {
  'appSettings.getWithMeta': (key) => ({
    value: SETTINGS[key],
    defaults: SETTINGS[key],
    overrides: {},
  }),
  'telemetry.getStatus': () => ({
    status: { envDisabled: false, userOptOut: false, hasKeyAndHost: true },
  }),
  'app.getPublicUrls': () => ({ docs: 'http://127.0.0.1:9' }),
  'app.setWindowChromeTheme': () => undefined,
  'dependencies.getAll': () => ({
    claude: { id: 'claude', category: 'agent', status: 'available' },
  }),
  'agentCatalog.get': () => ({
    success: true,
    data: { models: [], permissionModes: [{ id: 'plan', label: 'Plan', isDefault: true }] },
  }),
  'confluence.checkConnection': () => ({ connected: true, siteUrl: 'https://acme.example' }),
  'confluence.listSpaces': () => ({
    success: true,
    data: { spaces: [{ key: 'ENG', name: 'Engineering' }] },
  }),
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, arg: string) => {
      const answer = ANSWERS[channel];
      if (!answer) throw new Error(`the card asked the main process for ${channel}`);
      return answer(arg);
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

// The cards and the view registry import each other; the app enters that cycle at the registry.
await import('@renderer/app/view-registry');
const { WorkspaceNavigateContext } = await import('@renderer/lib/layout/navigation-provider');
const { ThemeProvider } = await import('@renderer/lib/providers/theme-provider');
const { default: NotificationSettingsCard } = await import(
  '@renderer/features/settings/components/NotificationSettingsCard'
);
const { default: TelemetryCard } = await import(
  '@renderer/features/settings/components/TelemetryCard'
);
const { default: TerminalSettingsCard } = await import(
  '@renderer/features/settings/components/TerminalSettingsCard'
);
const { default: DefaultAgentSettingsCard } = await import(
  '@renderer/features/settings/components/DefaultAgentSettingsCard'
);
const { ArtifactsSettingsCard } = await import(
  '@renderer/features/settings/components/ArtifactsSettingsCards'
);
const { DefaultPermissionModeSettingsCard } = await import(
  '@renderer/features/settings/components/DefaultPermissionModeSettingsCard'
);
const { TeamSharingPolicyCard } = await import(
  '@renderer/features/settings/components/TeamSharingPolicyCard'
);
const { PublishingSettingsCard } = await import(
  '@renderer/features/settings/components/PublishingSettingsCard'
);

function signedInTeamOwner(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['account:session'], { authState: 'signed_in', user: { orgId: 'org-1' } });
  client.setQueryData(['orgs'], [{ org_id: 'org-1', role: 'owner' }]);
  client.setQueryData(['sharing-policy', 'org-1'], {
    allow_public_links: true,
    allow_confluence_publishing: false,
  });
  return client;
}

interface Row {
  role: 'switch' | 'combobox';
  title: string;
  description: string | null;
}

const CARDS: { card: string; node: ReactNode; client?: () => QueryClient; rows: Row[] }[] = [
  {
    card: 'Notifications',
    node: <NotificationSettingsCard />,
    rows: [
      {
        role: 'switch',
        title: 'Notifications',
        description: 'Get notified when agents need your attention.',
      },
      { role: 'switch', title: 'Sound', description: 'Play audio cues for agent events.' },
      { role: 'combobox', title: 'Sound timing', description: 'When to play sounds.' },
      { role: 'switch', title: 'OS notifications', description: 'Show system banners' },
    ],
  },
  {
    card: 'Telemetry',
    node: <TelemetryCard />,
    rows: [{ role: 'switch', title: 'Anonymous usage data', description: 'sending anonymous' }],
  },
  {
    card: 'Team sharing policy',
    node: <TeamSharingPolicyCard />,
    client: signedInTeamOwner,
    rows: [
      { role: 'switch', title: 'Allow public links', description: 'anyone who has the link' },
      {
        role: 'switch',
        title: 'Allow publishing to Confluence',
        description: 'Authors can publish',
      },
    ],
  },
  {
    card: 'Artifacts',
    node: <ArtifactsSettingsCard />,
    rows: [
      { role: 'switch', title: 'Let agents create artifacts', description: 'Agents can save' },
      {
        role: 'switch',
        title: 'Ask before deleting a shared artifact',
        description: 'Deleting breaks the link',
      },
    ],
  },
  {
    card: 'Terminal',
    node: <TerminalSettingsCard />,
    rows: [{ role: 'switch', title: 'Auto-copy selected text', description: 'copy text' }],
  },
  {
    card: 'Default permission mode',
    node: <DefaultPermissionModeSettingsCard />,
    rows: [{ role: 'combobox', title: 'Claude Code', description: null }],
  },
  {
    card: 'Default agent',
    node: <DefaultAgentSettingsCard />,
    rows: [{ role: 'combobox', title: 'Default agent', description: 'selected by default' }],
  },
  {
    card: 'Publishing',
    node: (
      <WorkspaceNavigateContext.Provider value={() => {}}>
        <PublishingSettingsCard />
      </WorkspaceNavigateContext.Provider>
    ),
    rows: [{ role: 'combobox', title: 'Default space', description: 'published to this space' }],
  },
];

/** The text the control's aria-describedby points at; a reference to nothing throws. */
function describedBy(control: Element): string | null {
  const ids = control.getAttribute('aria-describedby');
  if (ids === null) return null;
  return ids
    .split(' ')
    .map((id) => {
      const target = document.getElementById(id);
      if (!target) throw new Error(`aria-describedby names #${id}, which is not on the page`);
      return target.textContent;
    })
    .join(' ');
}

afterEach(unmountAll);

describe('settings rows name their controls', () => {
  for (const { card, node, client, rows } of CARDS) {
    it(card, async () => {
      const host = mount(<ThemeProvider>{node}</ThemeProvider>, client?.());
      await expect
        .poll(() => host.querySelectorAll('[role="switch"], [role="combobox"]').length)
        .toBe(rows.length);

      for (const { role, title, description } of rows) {
        const control = page.getByRole(role, { name: title, exact: true });
        await expect
          .poll(() => control.elements().length, { message: `${role} "${title}"` })
          .toBe(1);
        const described = describedBy(control.element());
        if (description === null) expect(described).toBeNull();
        else expect(described).toContain(description);
      }
    });
  }
});
