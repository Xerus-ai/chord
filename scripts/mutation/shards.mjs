// A large change's mutants, split over parallel jobs (devstation-zb8y.1). One machine runs one mutant
// at a time (stryker.config.mjs concurrency), so CI runs several machines: every shard mutates all
// the changed ranges and runs only its own mutants (shard-runner.mjs), and the join takes each
// mutant's result from the shard that owns it. The ranges themselves are never cut: Stryker drops a
// mutant that crosses the end of a range, and one table or function can hold hundreds.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export class Refusal extends Error {}

/** How shard-runner.mjs begins the message of an error no test caught; run.mjs reads it. */
export const ESCAPED_FROM = 'escaped a test in ';

// PR #58's 1,817 changed lines hold 1,276 mutants: 19 shards of 67 or 68. Shards 1 and 10, run on
// their own in a cloud container, took 4 minutes each with the first test run and without setup, and
// shard 19 took 5. CI runs 20 at once (ci.yml max-parallel): above 2,000 lines they run in waves.
const LINES_PER_SHARD = 100;
// The most jobs GitHub takes in one matrix. A larger change gets longer shards, not lost ones.
const MAX_SHARDS = 256;

/** The number of shards for `file:a-b` ranges, at least 1. */
export function shardCount(ranges) {
  const lines = ranges.reduce((n, r) => {
    const [, a, b] = /:(\d+)-(\d+)$/.exec(r);
    return n + Number(b) - Number(a) + 1;
  }, 0);
  return Math.min(MAX_SHARDS, Math.max(1, Math.ceil(lines / LINES_PER_SHARD)));
}

/** The shard (1..of) that runs a mutant. Stryker numbers mutants in file order, so a file whose
 *  mutants are slow is spread over every shard. */
export function ownerOf(id, of) {
  return (Number(id) % of) + 1;
}

export const shardFile = (dir, shard) => join(dir, `shard-${shard}.json`);

/** What a shard hands to the join: its report, with every mutant it does not own left pending. */
export function shardRecord(report, ranges, shard) {
  const of = shardCount(ranges);
  for (const { mutants } of Object.values(report.files))
    for (const m of mutants) if (ownerOf(m.id, of) !== shard) m.status = 'Pending';
  return { shard, of, ranges, report };
}

/** The mutants of a report by id: what each one is, wherever it ran. */
function identities(report) {
  return Object.entries(report.files)
    .flatMap(([file, { mutants }]) =>
      mutants.map((m) =>
        JSON.stringify([m.id, file, m.location.start, m.location.end, m.mutatorName, m.replacement])
      )
    )
    .sort();
}

function readRecord(dir, shard) {
  const file = shardFile(dir, shard);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Refusal(`shard ${shard} gave no report: ${e.message}`);
  }
}

/** One report over every shard of these ranges, each mutant's result from the shard that owns it.
 *  Refuses unless all of them measured this change, split this way, down to their last mutant. */
export function joinShards(dir, ranges) {
  const of = shardCount(ranges);
  const records = Array.from({ length: of }, (_, i) => readRecord(dir, i + 1));
  const mutants = identities(records[0].report);
  const results = new Map();
  records.forEach((r, i) => {
    const shard = i + 1;
    if (r.shard !== shard || r.of !== of)
      throw new Refusal(`shard ${shard} of ${of}: its report is of shard ${r.shard} of ${r.of}`);
    if (JSON.stringify(r.ranges) !== JSON.stringify(ranges))
      throw new Refusal(`shard ${shard} of ${of}: its report is of other changed lines`);
    if (JSON.stringify(identities(r.report)) !== JSON.stringify(mutants))
      throw new Refusal(`shard ${shard} of ${of}: its mutants are not the ones of shard 1`);
    for (const m of Object.values(r.report.files).flatMap((f) => f.mutants)) {
      if (ownerOf(m.id, of) !== shard) continue;
      if (m.status === 'Pending')
        throw new Refusal(`shard ${shard} of ${of} did not run its mutant ${m.id}`);
      results.set(m.id, m);
    }
  });
  const files = Object.entries(records[0].report.files).map(([name, f]) => [
    name,
    { ...f, mutants: f.mutants.map((m) => results.get(m.id)) },
  ]);
  return { ...records[0].report, files: Object.fromEntries(files) };
}
