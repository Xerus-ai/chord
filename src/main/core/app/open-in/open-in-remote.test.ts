import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sshConnections } from '@main/db/schema';
import { simulatePlatform, type SimulatedPlatform } from '../_testing/simulated-platform';
import type { TestExternalOpener } from '../_testing/test-external-opener';

/**
 * "Open in" for a folder on an SSH host, through the real controller: what each
 * app is asked to open, per platform. Terminals are stub programs on PATH.
 * `electron` is the test keychain plus a recording `shell`; the connection is a
 * row in a real SQLite database.
 */
vi.mock('electron', async () => {
  const { electronWithTestKeychain } = await import('@main/core/account/_testing/test-keychain');
  const { testExternalOpener } = await import('../_testing/test-external-opener');
  return { ...electronWithTestKeychain(), shell: testExternalOpener() };
});

vi.mock('@main/db/client', async () => {
  const { createMigratedTestDb } = await import('@main/db/_testing/migrated-test-db');
  return { db: createMigratedTestDb() };
});

const electron = await import('electron');
const opener = electron.shell as unknown as TestExternalOpener;
const { db } = await import('@main/db/client');
const { appController } = await import('../controller');

await db
  .insert(sshConnections)
  .values({ id: 'ssh-1', name: 'box', host: 'example.com', username: 'alice', port: 2222 });

const REMOTE_SHELL =
  '(if command -v infocmp >/dev/null 2>&1 && [ -n "${TERM:-}" ] && infocmp "${TERM}" >/dev/null 2>&1; then :; else export TERM=xterm-256color; fi) && (exec "${SHELL:-/bin/bash}" || exec /bin/bash || exec /bin/sh)';
const SSH_ARGV = [
  'ssh',
  'alice@example.com',
  '-o',
  'ControlMaster=no',
  '-o',
  'ControlPath=none',
  '-p',
  '2222',
  '-t',
  `cd '/srv/my repo' && ${REMOTE_SHELL}`,
];

describe.skipIf(process.platform === 'win32')('openIn for a remote folder', () => {
  let machine: SimulatedPlatform | undefined;
  beforeEach(() => {
    opener.reset();
  });
  afterEach(() => {
    machine?.restore();
    machine = undefined;
  });

  function openRemote(app: Parameters<typeof appController.openIn>[0]['app']) {
    return appController.openIn({
      app,
      path: '/srv/my repo',
      isRemote: true,
      sshConnectionId: 'ssh-1',
    });
  }

  it.each(['darwin', 'linux', 'win32'] as const)(
    'opens an editor by its remote URL on %s',
    async (platform) => {
      machine = simulatePlatform(platform);
      for (const app of ['vscode', 'vscodium', 'cursor'] as const) {
        expect(await openRemote(app)).toEqual({ success: true });
      }
      expect(opener.opened()).toEqual(
        ['vscode', 'vscodium', 'cursor'].map(
          (scheme) => `${scheme}://vscode-remote/ssh-remote+alice%40example.com/srv/my repo`
        )
      );
    }
  );

  it.each([
    ['terminal', 'Terminal', /^tell application "Terminal" to do script "ssh /],
    [
      'iterm2',
      'iTerm',
      /^tell application "iTerm" to create window with default profile command "ssh /,
    ],
  ] as const)('runs ssh in %s on macOS through AppleScript', async (app, name, script) => {
    machine = simulatePlatform('darwin');
    machine.install('osascript');

    expect(await openRemote(app)).toEqual({ success: true });
    const args = machine.launched()?.args ?? [];
    expect([args[0], args[2], args[3]]).toEqual([
      '-e',
      '-e',
      `tell application "${name}" to activate`,
    ]);
    expect(args[1]).toMatch(script);
    // The shell's own quotes, escaped for the AppleScript string.
    expect(args[1]).toContain('[ -n \\"${TERM:-}\\" ]');
  });

  it('opens Warp on macOS by its URL', async () => {
    machine = simulatePlatform('darwin');

    expect(await openRemote('warp')).toEqual({ success: true });
    const url = new URL(opener.opened()[0]);
    expect(url.href).toMatch(/^warp:\/\/action\/new_window\?cmd=/);
    expect(url.searchParams.get('cmd')).toMatch(/^ssh .*alice@example\.com/);
  });

  it.each([
    ['ghostty', 'linux', 'ghostty', ['-e', ...SSH_ARGV]],
    ['kitty', 'linux', 'kitty', SSH_ARGV],
    [
      'ghostty',
      'darwin',
      'open',
      ['-n', '-b', 'com.mitchellh.ghostty', '--args', '-e', ...SSH_ARGV],
    ],
    ['kitty', 'darwin', 'open', ['-n', '-b', 'net.kovidgoyal.kitty', '--args', ...SSH_ARGV]],
    // Without `open`, the program itself is the last attempt.
    ['ghostty', 'darwin', 'ghostty', ['-e', ...SSH_ARGV]],
  ] as const)('runs ssh in %s on %s with %s', async (app, platform, program, args) => {
    machine = simulatePlatform(platform);
    machine.install(program);

    expect(await openRemote(app)).toEqual({ success: true });
    expect(machine.launched()).toMatchObject({ program, args });
  });

  it.each([
    ['windsurf', 'linux', 'Windsurf'],
    ['finder', 'darwin', 'Finder'],
    ['terminal', 'win32', 'Terminal'],
  ] as const)('says that %s on %s cannot open a remote folder', async (app, platform, label) => {
    machine = simulatePlatform(platform);

    expect(await openRemote(app)).toEqual({
      success: false,
      error: `${label} cannot open a folder over SSH on this platform.`,
    });
    expect(opener.opened()).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('checkInstalledApps', () => {
  it.each([
    ['win32', 'code-insiders.cmd'],
    ['linux', 'code-insiders'],
  ] as const)('lists on %s what is on PATH and what is always there', async (platform, file) => {
    const machine = simulatePlatform(platform);
    try {
      machine.install(file);
      const apps = await appController.checkInstalledApps();
      expect(Object.keys(apps).filter((id) => apps[id])).toEqual(['finder', 'vscode', 'terminal']);
    } finally {
      machine.restore();
    }
  });
});
