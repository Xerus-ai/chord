import { app } from 'electron';

/** Hands a probe's result to `runInElectron` and ends the probe's Electron. */
export function runProbe(probe: () => Promise<unknown>): void {
  setTimeout(() => {
    process.stderr.write('the probe took over 25s\n', () => app.exit(1));
  }, 25_000);
  void app
    .whenReady()
    .then(probe)
    .then((result) => {
      process.stdout.write(`PROBE_RESULT ${JSON.stringify(result)}\n`, () => app.exit(0));
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`, () =>
        app.exit(1)
      );
    });
}
