import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { refetchFailedLaneReads } from './lane-read-recovery';

/**
 * devstation-i3y5.39: the Files list and a commit tab read once and do not
 * poll, so a read that failed while main could not open the lane stayed on
 * its error after the lane was fine again. A real QueryClient with real
 * observers, as a mounted panel has.
 */
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** A mounted read that answers with `answers` in turn; how often it ran. */
function mountRead(client: QueryClient, queryKey: unknown[], answers: (string | Error)[]) {
  const read = { runs: 0 };
  const observer = new QueryObserver<string>(client, {
    queryKey,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const answer = answers[Math.min(read.runs, answers.length - 1)];
      read.runs += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  stops.push(observer.subscribe(() => {}));
  return read;
}

const dataOf = (client: QueryClient, key: unknown[]) => client.getQueryState(key)?.data;
const statusOf = (client: QueryClient, key: unknown[]) => client.getQueryState(key)?.status;

describe('refetchFailedLaneReads', () => {
  it("fetches the lane's failed reads again, and nothing else", async () => {
    const client = new QueryClient();
    const files = ['rail', 'fs', 'list', 'lane-a', ''];
    const commit = ['git', 'commitFiles', 'lane-a', 'abc'];
    const healthy = ['rail', 'git', 'log', 'lane-a', 20];
    const otherLane = ['rail', 'fs', 'list', 'lane-b', ''];
    mountRead(client, files, [new Error('gone'), 'files']);
    mountRead(client, commit, [new Error('gone'), 'commit']);
    const healthyRead = mountRead(client, healthy, ['log']);
    const otherRead = mountRead(client, otherLane, [new Error('gone')]);
    await vi.waitFor(() => {
      expect([files, commit, otherLane].map((key) => statusOf(client, key))).toEqual([
        'error',
        'error',
        'error',
      ]);
      expect(dataOf(client, healthy)).toBe('log');
    });

    await refetchFailedLaneReads(client, 'lane-a');

    expect(dataOf(client, files)).toBe('files');
    expect(dataOf(client, commit)).toBe('commit');
    expect(healthyRead.runs).toBe(1);
    expect(otherRead.runs).toBe(1);
  });

  // Between two of its own retries a read is not failed yet, and the next one can be seconds away.
  it('does not wait out the pause before a read tries again', async () => {
    const client = new QueryClient();
    const key = ['rail', 'fs', 'list', 'lane-a', ''];
    let runs = 0;
    const observer = new QueryObserver<string>(client, {
      queryKey: key,
      retryDelay: 60_000,
      queryFn: async () => {
        runs += 1;
        if (runs === 1) throw new Error('gone');
        return 'files';
      },
    });
    stops.push(observer.subscribe(() => {}));
    await vi.waitFor(() => expect(client.getQueryState(key)?.fetchFailureCount).toBe(1));

    await refetchFailedLaneReads(client, 'lane-a');

    expect(dataOf(client, key)).toBe('files');
  });
});
