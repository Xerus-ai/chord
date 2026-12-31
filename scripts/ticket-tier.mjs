#!/usr/bin/env node
// The `risk-tier` status of a pull request GitHub reviews against its ticket (devstation-2dgv.236), as the
// step output `description=`: the tier of its files, as auto-merge.mjs computes it, and critical when a
// ticket label is one of the tier list's critical_labels, which the files alone do not show.
//
//   node ticket-tier.mjs --tiers <json> --files <jsonl> --changed <n> --labels <json>
// Exit 2 on input it cannot read: no tier is posted, and auto-merge waits for one.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { computedTier, readFiles, readTiers } from './auto-merge.mjs';

const MAX_DESCRIPTION = 140; // GitHub's limit on a commit status description

function fail(message) {
  process.stderr.write(`ticket-tier: ${message}\n`);
  process.exit(2);
}

const names = ['tiers', 'files', 'changed', 'labels'];
const { values } = parseArgs({
  options: Object.fromEntries(names.map((n) => [n, { type: 'string' }])),
});
const missing = names.filter((n) => !values[n]);
if (missing.length) fail(`missing --${missing.join(', --')}`);
const changed = Number(values.changed);
if (!Number.isInteger(changed)) fail(`--changed ${values.changed} is not a number`);
const labels = JSON.parse(readFileSync(values.labels, 'utf8'));
if (!Array.isArray(labels)) fail(`${values.labels} is not a list of labels`);

const tiers = readTiers(values.tiers);
const { critical, high } = computedTier(tiers, readFiles(values.files), changed);
const labelled = tiers.critical_labels.filter((l) => labels.includes(l)).map((l) => `label ${l}`);
const why = [...labelled, ...critical];
const tier = why.length ? 'critical' : high.length ? 'high' : 'low';
const text = tier === 'low' ? tier : `${tier}: ${[...why, ...high].join('; ')}`;
process.stdout.write(`description=${text.replace(/\s+/g, ' ').slice(0, MAX_DESCRIPTION)}\n`);
