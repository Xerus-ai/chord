import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { joinShards, shardCount } from './mutation/shards.mjs';

/**
 * devstation-zb8y.1: how many shards a change gets, and when the join refuses their reports, on
 * reports written here. mutation-shards.test.ts runs the same code through the command and Stryker.
 */
const dir = mkdtempSync(join(tmpdir(), 'mutation-join-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the number of shards (zb8y.1)', () => {
  // PR #58 was 74 ranges: counting the first alone would send the whole change to one shard.
  it('adds up the lines of every range', () => {
    expect(shardCount(['src/a.ts:1-30', 'src/b.ts:11-60', 'server/src/c.ts:1-900'])).toBe(10);
  });

  it('starts another shard with line 101', () => {
    expect(shardCount(['src/a.ts:1-100'])).toBe(1);
    expect(shardCount(['src/a.ts:1-100', 'src/b.ts:7-7'])).toBe(2);
  });
});

describe('the join takes a result only for the same mutant (zb8y.1)', () => {
  const ranges = ['src/a.ts:1-150'];
  const report = () => ({
    shard: 1,
    of: 2,
    ranges,
    report: {
      files: {
        'src/a.ts': {
          source: '',
          mutants: ['0', '1'].map((id) => ({
            id,
            status: 'Killed',
            mutatorName: 'BooleanLiteral',
            replacement: 'true',
            location: { start: { line: 4, column: 2 }, end: { line: 4, column: 7 } },
          })),
        } as { source: string; mutants: Mutant[] },
      } as Record<string, { source: string; mutants: Mutant[] }>,
    },
  });
  type Mutant = {
    id: string;
    status: string;
    mutatorName: string;
    replacement: string;
    location: { start: Place; end: Place };
  };
  type Place = { line: number; column: number };
  type Shard = ReturnType<typeof report>;

  /** Joins shard 1's report with shard 2's as `edit` leaves it: mutant 1 is shard 2's own. */
  const joined = (edit: (s: Shard, own: Mutant) => void) => {
    const two = { ...report(), shard: 2 };
    edit(two, two.report.files['src/a.ts'].mutants[1]);
    writeFileSync(join(dir, 'shard-1.json'), JSON.stringify(report()));
    writeFileSync(join(dir, 'shard-2.json'), JSON.stringify(two));
    return joinShards(dir, ranges);
  };

  it('takes each mutant from the shard that owns it', () => {
    const { files } = joined((_, own) => (own.status = 'Survived'));
    expect(files['src/a.ts'].mutants.map((m: Mutant) => m.status)).toEqual(['Killed', 'Survived']);
  });

  it.each<[string, (s: Shard, own: Mutant) => void]>([
    ['replacement', (_, own) => (own.replacement = 'false')],
    ['start', (_, own) => (own.location.start.line = 3)],
    ['end', (_, own) => (own.location.end.column = 8)],
    ['mutator', (_, own) => (own.mutatorName = 'StringLiteral')],
    [
      'file',
      (s) => {
        s.report.files = { 'src/b.ts': s.report.files['src/a.ts'] };
      },
    ],
  ])('refuses a mutant with another %s under the same id', (_, edit) => {
    expect(() => joined(edit)).toThrow('shard 2 of 2: its mutants are not the ones of shard 1');
  });

  it('refuses a file that holds the report of another shard', () => {
    expect(() => joined((s) => (s.shard = 1))).toThrow('its report is of shard 1 of 2');
  });
});
