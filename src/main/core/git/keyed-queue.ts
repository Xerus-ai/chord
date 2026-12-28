/**
 * Runs operations that share a key one after another, in the order they were
 * asked for; operations under different keys do not wait for each other.
 */
export function createKeyedQueue(): <T>(key: string, run: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();

  return <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const tail = tails.get(key) ?? Promise.resolve();

    // `then(run, run)` so a rejected predecessor still releases the chain.
    const result = tail.then(run, run);
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    tails.set(key, settled);

    void settled.then(() => {
      // Drop the entry once this op is the last one queued, so the map tracks
      // active keys rather than every one the app has ever used.
      if (tails.get(key) === settled) tails.delete(key);
    });

    return result;
  };
}
