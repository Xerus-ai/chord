import { APP_ORIGIN } from './protocol';

/**
 * `<scheme>://<host>` of a URL. Not `URL.origin`: Node answers 'null' there for
 * the app's own scheme.
 */
function originOf(url: string): string {
  const { protocol, host } = new URL(url);
  return `${protocol}//${host}`;
}

/** Where the main window's document comes from: the app scheme, or in dev Vite's server. */
export function getAppOrigin(): string {
  return import.meta.env.DEV ? originOf(process.env.ELECTRON_RENDERER_URL!) : APP_ORIGIN;
}

/** Whether a URL is the app's own document. */
export function isAppUrl(url: string): boolean {
  return URL.canParse(url) && originOf(url) === getAppOrigin();
}
