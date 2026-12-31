/**
 * Which repository the dashboard composer starts work in (devstation-eu3h.5). The bug this
 * catches: the list reloads after a folder is added and the choice falls back to the first
 * repository, so the next work item is created in one the user did not pick.
 */
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '@renderer/index.css';
import { mount, unmountAll } from './mount';

const first = { id: 'a', path: '/work/first', alias: 'first' };
const picked = { id: 'z', path: '/work/picked', alias: 'picked' };
let reads = 0;

const ANSWERS: Record<string, () => unknown> = {
  'app.openSelectDirectoryDialog': () => picked.path,
  'appSettings.getWithMeta': () => ({ value: 'claude', defaults: 'claude', overrides: {} }),
  'repos.getAll': () => {
    reads += 1;
    return { success: true, data: { repos: [first, picked] } };
  },
  // Chord knows the folder already: the main process answers with the row it has.
  'repos.create': () => ({ success: true, data: { repo: picked } }),
};

Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string) => {
      const answer = ANSWERS[channel];
      if (!answer) throw new Error(`the screen asked the main process for ${channel}`);
      return answer();
    },
    eventSend: () => {},
    eventOn: () => () => {},
  },
});

// The app enters the views' import cycle at the registry.
await import('@renderer/app/view-registry');
const { queryClient } = await import('@renderer/lib/query-client');
const { ModalProvider } = await import('@renderer/lib/modal/modal-provider');
const { CreateWorkItemInput } = await import('@renderer/features/work-list/create-work-item-input');

afterEach(() => {
  unmountAll();
  queryClient.clear();
});

it('keeps the repository just browsed to when the list reloads', async () => {
  mount(
    <ModalProvider>
      <CreateWorkItemInput onCreated={() => {}} />
    </ModalProvider>,
    queryClient
  );
  await page.getByTitle(first.path).click();
  await page.getByText('Browse folder...').click();
  await expect.poll(() => reads).toBe(2);
  await new Promise((resolve) => setTimeout(resolve, 200)); // the reloaded list is drawn

  const pill = document.querySelector('button[aria-haspopup=menu][title^="/work/"]');
  expect(pill?.getAttribute('title')).toBe(picked.path);
});
