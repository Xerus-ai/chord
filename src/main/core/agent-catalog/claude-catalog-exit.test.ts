import { homedir } from 'node:os';
import { expect, it } from 'vitest';
import { probeClaudeCatalog } from './claude-catalog';

const runningChildren = () =>
  process.getActiveResourcesInfo().filter((resource) => resource === 'ProcessWrap');

// Real CLI, no mocks. A CLI still going down writes its files: it brought back the tests' temporary
// home after the run had removed it (devstation-tv8n.242).
it('the CLI has exited once the catalog is there', { timeout: 60_000 }, async () => {
  const probe = probeClaudeCatalog(homedir());
  await expect.poll(runningChildren, { timeout: 30_000 }).toHaveLength(1);

  await probe;
  // Node lets go of an exited child's handle within this turn of its event loop.
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runningChildren()).toEqual([]);
});
