/**
 * Electron's `shell.openExternal` for main-process suites: keeps the URLs it
 * was given, as the OS would receive them.
 *
 * Imports nothing: an `electron` mock factory loads this module (same rule as
 * `test-clipboard.ts`).
 */
export interface TestExternalOpener {
  openExternal(url: string): Promise<void>;
  /** The URLs opened since the last `reset()`. */
  opened(): string[];
  reset(): void;
}

export function testExternalOpener(): TestExternalOpener {
  let urls: string[] = [];
  return {
    async openExternal(url) {
      urls.push(url);
    },
    opened: () => urls,
    reset() {
      urls = [];
    },
  };
}
