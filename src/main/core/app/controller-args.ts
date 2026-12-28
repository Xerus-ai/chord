import { z } from 'zod';
import { openInAppIdSchema } from '@shared/open-in-apps';

export const appArgSchemas = {
  openExternal: z.tuple([z.string()]),
  clipboardWriteText: z.tuple([z.string()]),
  openIn: z.tuple([
    z.strictObject({
      app: openInAppIdSchema,
      path: z.string(),
      isRemote: z.boolean().optional(),
      sshConnectionId: z.string().nullable().optional(),
    }),
  ]),
  checkInstalledApps: z.tuple([]),
  listInstalledFonts: z.tuple([z.strictObject({ refresh: z.boolean().optional() }).optional()]),
  openSelectDirectoryDialog: z.tuple([z.strictObject({ title: z.string(), message: z.string() })]),
  getPublicUrls: z.tuple([]),
  getAppVersion: z.tuple([]),
  getDesktopCompatibility: z.tuple([]),
  getFeatureFlags: z.tuple([]),
  getElectronVersion: z.tuple([]),
  getPlatform: z.tuple([]),
  isWindowFullScreen: z.tuple([]),
  setWindowChromeTheme: z.tuple([z.enum(['dark', 'light'])]),
};
