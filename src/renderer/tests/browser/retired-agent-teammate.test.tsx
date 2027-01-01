/**
 * A teammate opens a shared chat of an agent Chord no longer runs (Gemini). Nobody can write there
 * any more, so it shows a notice where the message field was. A Claude Code chat of the same work
 * item is the control: it keeps its field. The thread runs under the app's own socket and chat
 * providers, against the local stand-in the browser project starts (cloud-api-stand-in.setup.ts).
 * Only the preload bridge is supplied: a signed-in teammate and their token.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { SharingState } from '@renderer/features/sharing/sharing-api';
import type { CloudWorkItem } from '@renderer/lib/cloud-api';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

/** Its own, so that the stand-in keeps this file's answers apart from the others'. */
const TOKEN = 'retired-agent-teammate';

const SESSION = {
  user: { userId: 'user-vera', username: 'vera', email: 'vera@example.com', avatarUrl: '' },
  isSignedIn: true,
  hasAccount: true,
  authState: 'signed_in',
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      if (channel === 'account.getSession') return SESSION;
      if (channel === 'account.getAccessToken') return TOKEN;
      if (channel === 'appSettings.getWithMeta')
        return { value: null, defaults: null, overrides: {} };
      return null;
    },
    eventOn: () => () => {},
    eventSend: () => {},
    getPathForFile: () => '',
  },
});

// The thread and the view registry import each other; the app enters that cycle at the registry.
await import('@renderer/app/view-registry');
const { ThemeProvider } = await import('@renderer/lib/providers/theme-provider');
const { SyncSocketContextProvider } = await import('@renderer/lib/sync/sync-socket-provider');
const { CloudChatProvider } = await import('@renderer/features/cloud-source/cloud-chat-context');
const { CloudChatThread } = await import('@renderer/features/cloud-source/cloud-chat-thread');
const { WorkItemSourceProvider } = await import('@renderer/features/work-list/work-item-source');
const { resolveWorkItemCapabilities } = await import(
  '@renderer/features/work-list/work-item-access'
);

const chat = (id: string, agent: string) => ({
  id,
  agent_provider_id: agent,
  title: null,
  status: 'suspended',
  model_label: null,
  permission_mode_label: null,
});

/** The owner's item as the cloud serves it: the teammate may edit and prompt, the owner is online. */
const ITEM = {
  access_scope: 'work_item',
  id: 'item-1',
  name: 'Fix the login',
  creator_id: 'user-owner',
  agent_provider: 'claude',
  approval_policy: 'participants',
  general_access: 'team',
  general_role: 'edit',
  creator_device_online: true,
  sessions: [chat('old-chat', 'gemini'), chat('new-chat', 'claude')],
} as unknown as CloudWorkItem;

/** Who the item is shared with, as the server answers a teammate: always with the item's team. */
const SHARING: SharingState = {
  caller_role: 'edit',
  author: { user_id: 'user-owner', email: 'olga@example.com', name: 'Olga', avatar_url: null },
  team: { id: 'team-1', name: 'Acme' },
  general_access: 'team',
  general_role: 'edit',
  members: [],
  artifact_members: [],
  team_allows_public_links: false,
  link: null,
  work_item: null,
};

const said = (id: string, sender: 'human' | 'agent', content: string, at: string) => ({
  id,
  work_item_id: ITEM.id,
  session_id: 'old-chat',
  sender_type: sender,
  sender_id: null,
  sender_name: sender === 'agent' ? 'Gemini' : 'Olga',
  content,
  message_type: 'text',
  metadata: {},
  created_at: at,
});

beforeAll(async () => {
  const answered = await fetch(`${import.meta.env.VITE_CLOUD_API_URL}/__answers`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({
      [`GET /work-items/${ITEM.id}/sharing`]: SHARING,
      'GET /organizations': [
        { org_id: SHARING.team.id, role: 'member', name: 'Acme', slug: null, created_at: '' },
      ],
      [`GET /organizations/${SHARING.team.id}/members`]: [
        { ...SHARING.author, role: 'owner' },
        {
          user_id: 'user-vera',
          role: 'member',
          email: 'vera@example.com',
          name: 'Vera',
          avatar_url: null,
        },
      ],
      [`GET /work-items/${ITEM.id}/messages?limit=100`]: [
        said('m1', 'human', 'Why does the login page reload twice?', '2026-11-02T10:00:00.000Z'),
        said('m2', 'agent', 'Drop one of the two redirects.', '2026-11-02T10:00:05.000Z'),
      ],
      ...Object.fromEntries(
        ['permission-requests', 'plan-requests', 'commands'].flatMap((list) =>
          ['', '?status=pending'].map((query) => [`GET /work-items/${ITEM.id}/${list}${query}`, []])
        )
      ),
    }),
  });
  expect(answered.status).toBe(204);
});

function openChat(sessionId: string) {
  mount(
    <ThemeProvider>
      <SyncSocketContextProvider>
        <WorkItemSourceProvider
          value={{
            kind: 'cloud',
            scope: 'work_item',
            workItemId: ITEM.id,
            layoutKey: 'teammate:item-1',
            item: ITEM,
            capabilities: resolveWorkItemCapabilities({
              viewer: 'member',
              role: 'edit',
              scope: 'work_item',
              approvalPolicy: 'participants',
            }),
          }}
        >
          <CloudChatProvider workItemId={ITEM.id} roomStatus="joined">
            <CloudChatThread sessionId={sessionId} />
          </CloudChatProvider>
        </WorkItemSourceProvider>
      </SyncSocketContextProvider>
    </ThemeProvider>
  );
}

const notice = () => page.getByText(/^Gemini is no longer supported in Chord/);
const messageField = () => page.getByRole('textbox');

afterEach(unmountAll);

describe("a teammate in the owner's chats", () => {
  it('reads the old Gemini chat and that Gemini is no longer supported, with no field to write in', async () => {
    openChat('old-chat');

    await expect.element(page.getByText('Drop one of the two redirects.')).toBeVisible();
    await expect.element(notice()).toBeVisible();
    await expect.element(page.getByText(/You can still read this chat/)).toBeVisible();
    // Only the owner can start another session in the work item.
    expect(page.getByText(/start a new session/).query()).toBeNull();
    expect(messageField().query()).toBeNull();
  });

  it('keeps the message field in a chat of an agent Chord runs', async () => {
    openChat('new-chat');

    await expect.element(page.getByText('No messages yet')).toBeVisible();
    await expect.element(messageField()).toBeVisible();
    await expect.element(messageField()).toBeEnabled();
    expect(notice().query()).toBeNull();
  });
});
