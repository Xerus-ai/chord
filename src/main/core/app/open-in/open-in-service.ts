import { eq } from 'drizzle-orm';
import {
  getAppById,
  getResolvedLabel,
  OPEN_IN_APPS,
  type OpenInAppId,
  type PlatformKey,
} from '@shared/open-in-apps';
import { db } from '@main/db/client';
import { sshConnections } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { checkCommand } from '../check-command';
import { checkMacApp, checkMacAppByName } from '../utils';
import { LAUNCH_SPECS, type AppLaunchSpec } from './launch-specs';
import { launchOnPosix } from './posix-launch';
import { launchRemote, type RemoteLauncher } from './remote-launch';
import { launchOnWindows } from './windows-launch';

export type OpenInArgs = {
  app: OpenInAppId;
  path: string;
  isRemote?: boolean;
  sshConnectionId?: string | null;
};

async function isAnyInstalled(
  names: string[] | undefined,
  check: (name: string) => Promise<boolean>
): Promise<boolean> {
  for (const name of names ?? []) {
    if (await check(name)) return true;
  }
  return false;
}

async function isInstalled(spec: AppLaunchSpec, platform: PlatformKey): Promise<boolean> {
  if (platform === 'win32') {
    const programs = spec.win32?.map((launch) => launch.program);
    return isAnyInstalled(programs, checkCommand);
  }
  const posix = spec[platform];
  return (
    (await isAnyInstalled(posix?.bundleIds, checkMacApp)) ||
    (await isAnyInstalled(posix?.appNames, checkMacAppByName)) ||
    (await isAnyInstalled(posix?.checkCommands, checkCommand))
  );
}

async function openRemote(
  launcher: RemoteLauncher,
  sshConnectionId: string,
  targetPath: string
): Promise<void> {
  const [connection] = await db
    .select()
    .from(sshConnections)
    .where(eq(sshConnections.id, sshConnectionId))
    .limit(1);
  if (!connection) throw new Error('SSH connection not found');
  const { host, username, port } = connection;
  await launchRemote(launcher({ host, username, port, targetPath }));
}

async function openLocal(
  label: string,
  spec: AppLaunchSpec,
  platform: PlatformKey,
  target: string
): Promise<void> {
  if (platform === 'win32') {
    if (spec.win32) return launchOnWindows(label, spec.win32, target);
  } else {
    const posix = spec[platform];
    if (posix) return launchOnPosix(label, posix, target);
  }
  throw new Error(`${label} is not available on this platform.`);
}

/** Finds and starts the apps of the "Open in" menu. */
class OpenInService {
  async checkInstalledApps(): Promise<Record<string, boolean>> {
    const platform = process.platform as PlatformKey;
    const availability: Record<string, boolean> = {};
    for (const { id, alwaysAvailable } of Object.values(OPEN_IN_APPS)) {
      try {
        availability[id] = alwaysAvailable || (await isInstalled(LAUNCH_SPECS[id], platform));
      } catch (error) {
        log.error(`Error checking installed app ${id}:`, error);
        availability[id] = false;
      }
    }
    return availability;
  }

  async openIn(args: OpenInArgs): Promise<void> {
    const { path: target, app: appId, isRemote = false, sshConnectionId } = args;
    if (!target || typeof target !== 'string' || !appId) throw new Error('Invalid arguments');

    const app = getAppById(appId);
    if (!app) throw new Error('Invalid app ID');

    const platform = process.platform as PlatformKey;
    const label = getResolvedLabel(app, platform);
    const spec = LAUNCH_SPECS[app.id];

    if (isRemote && sshConnectionId) {
      const launcher = spec.remote?.[platform];
      if (!launcher) throw new Error(`${label} cannot open a folder over SSH on this platform.`);
      return openRemote(launcher, sshConnectionId, target);
    }
    return openLocal(label, spec, platform, target);
  }
}

export const openInService = new OpenInService();
