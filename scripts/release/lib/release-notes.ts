import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { SITE_URL } from './config.ts';
import { info } from './log.ts';
import { meetsMinimum } from './min-desktop.ts';
import { parseReleaseTag } from './release-plan.ts';
import type { ReleaseStore } from './upload-order.ts';

/**
 * What the website's changelog says about a release, in plain words for the people who use Chord
 * (devstation-i3y5.15): `release-notes/<version>.json`, its picture in `release-notes/media/`.
 * CHANGELOG.md lists the commits; this does not. Every release publishes all of them again, as
 * `changelog.json` for the page and `changelog.xml` for feed readers, beside the update manifests.
 */
export const NOTES_DIR = 'release-notes';

export interface ReleaseNotes {
  /** Without the v: 1.0.0-canary.1. */
  version: string;
  date: string;
  title: string;
  summary: string;
  media?: { type: 'image' | 'video'; file: string; alt: string; width: number; height: number };
  highlights: { title: string; body: string }[];
  improvements: string[];
  fixes: string[];
}

const MEDIA_TYPES: Record<string, { type: 'image' | 'video'; contentType: string }> = {
  '.jpg': { type: 'image', contentType: 'image/jpeg' },
  '.png': { type: 'image', contentType: 'image/png' },
  '.webp': { type: 'image', contentType: 'image/webp' },
  '.mp4': { type: 'video', contentType: 'video/mp4' },
};
const FIELDS = [
  'version',
  'date',
  'title',
  'summary',
  'media',
  'highlights',
  'improvements',
  'fixes',
];

/** Reads one object's fields, each refusal naming the file and the field. */
function fieldsOf(value: unknown, where: string, known: string[]) {
  const refuse = (what: string): never => {
    throw new Error(`${where}${what}`);
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return refuse(' is not an object');
  }
  const object = value as Record<string, unknown>;
  const unknown = Object.keys(object).filter((key) => !known.includes(key));
  if (unknown.length > 0) refuse(` has no field ${unknown.join(', ')}`);
  const text = (key: string, v: unknown = object[key]): string => {
    if (typeof v !== 'string' || v.trim() === '') return refuse(`.${key} is not a text`);
    // Not allowed in XML 1.0, escaped or not: one would break the whole feed.
    return /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(v)
      ? refuse(`.${key} holds a control character`)
      : v;
  };
  const list = (key: string): unknown[] => {
    const v = object[key];
    return Array.isArray(v) ? v : refuse(`.${key} is not a list`);
  };
  return {
    refuse,
    text,
    list,
    lines: (key: string) => list(key).map((v, i) => text(`${key}[${i}]`, v)),
    size: (key: string): number => {
      const v = object[key];
      return typeof v === 'number' && Number.isInteger(v) && v > 0
        ? v
        : refuse(`.${key} is not a size in pixels`);
    },
  };
}

function parseMedia(value: unknown, where: string): NonNullable<ReleaseNotes['media']> {
  const f = fieldsOf(value, where, ['type', 'file', 'alt', 'width', 'height']);
  const file = f.text('file');
  const known = MEDIA_TYPES[extname(file)];
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(file) || !known) {
    f.refuse(
      `.file is not a file name in ${NOTES_DIR}/media ending in ${Object.keys(MEDIA_TYPES).join(', ')}`
    );
  }
  if (f.text('type') !== known.type) f.refuse(`.type of ${file} is ${known.type}`);
  return {
    type: known.type,
    file,
    alt: f.text('alt'),
    width: f.size('width'),
    height: f.size('height'),
  };
}

/** The notes in a `<version>.json`; throws, naming the field, on anything the website could not show. */
export function parseReleaseNotes(text: string, version: string): ReleaseNotes {
  const where = `${NOTES_DIR}/${version}.json`;
  const value = JSON.parse(text) as { media?: unknown };
  const f = fieldsOf(value, where, FIELDS);
  parseReleaseTag(`v${version}`);
  if (f.text('version') !== version) f.refuse(`.version is not ${version}, the file's name`);
  const date = f.text('date');
  // Date.parse rolls 2027-02-30 over to March: the day must come back as it was written.
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
    f.refuse('.date is not a day (YYYY-MM-DD)');
  }
  const notes: ReleaseNotes = {
    version,
    date,
    title: f.text('title'),
    summary: f.text('summary'),
    ...(value.media === undefined ? {} : { media: parseMedia(value.media, `${where}.media`) }),
    highlights: f.list('highlights').map((h, i) => {
      const item = fieldsOf(h, `${where}.highlights[${i}]`, ['title', 'body']);
      return { title: item.text('title'), body: item.text('body') };
    }),
    improvements: f.lines('improvements'),
    fixes: f.lines('fixes'),
  };
  if (notes.highlights.length + notes.improvements.length + notes.fixes.length === 0) {
    f.refuse(' says nothing: no highlight, improvement or fix');
  }
  return notes;
}

function byNewest(a: ReleaseNotes, b: ReleaseNotes): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  return meetsMinimum(a.version, b.version) ? -1 : 1;
}

/** Every release's notes, newest first. */
export function readAllNotes(dir: string): ReleaseNotes[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => parseReleaseNotes(readFileSync(join(dir, name), 'utf8'), name.slice(0, -5)))
    .sort(byNewest);
}

/** A picture's key in the bucket, whose files the website serves under /releases/. */
const mediaKey = (file: string) => `notes-${file}`;

/** changelog.json: the shape chord-landing's src/lib/changelog.ts reads. */
export function buildChangelog(all: ReleaseNotes[]): string {
  const releases = all.map(({ media, ...notes }) => {
    if (!media) return notes;
    const { file, ...rest } = media;
    return { ...notes, media: { ...rest, src: `/releases/${mediaKey(file)}` } };
  });
  return `${JSON.stringify({ releases }, null, 2)}\n`;
}

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function describe(notes: ReleaseNotes): string {
  const p = (text: string) => `<p>${escapeXml(text)}</p>`;
  const bullets = (title: string, items: string[]) =>
    items.length === 0
      ? ''
      : `<h3>${title}</h3><ul>${items.map((i) => `<li>${escapeXml(i)}</li>`).join('')}</ul>`;
  return [
    p(notes.summary),
    ...notes.highlights.map((h) => `<h3>${escapeXml(h.title)}</h3>${p(h.body)}`),
    bullets('Improvements', notes.improvements),
    bullets('Fixes', notes.fixes),
  ].join('');
}

/** changelog.xml, RSS 2.0. A release's page is found by its version, so its link needs no title. */
export function buildFeed(all: ReleaseNotes[]): string {
  const items = all.map((notes) => {
    const link = `${SITE_URL}/changelog/${notes.version}`;
    return [
      '    <item>',
      `      <title>${escapeXml(`${notes.version}: ${notes.title}`)}</title>`,
      `      <link>${link}</link>`,
      `      <guid>${link}</guid>`,
      `      <pubDate>${new Date(`${notes.date}T00:00:00Z`).toUTCString()}</pubDate>`,
      `      <description>${escapeXml(describe(notes))}</description>`,
      '    </item>',
    ].join('\n');
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Chord releases</title>
    <link>${SITE_URL}/changelog</link>
    <description>What is new in each Chord release.</description>
    <atom:link href="${SITE_URL}/releases/changelog.xml" rel="self" type="application/rss+xml" />
${items.join('\n')}
  </channel>
</rss>
`;
}

/** Uploads what the page reads last: changelog.json never names a picture that is not there yet. */
export async function publishChangelog(store: ReleaseStore, dir: string): Promise<void> {
  const all = readAllNotes(dir);
  const put = async (key: string, data: Uint8Array, contentType: string) => {
    await store.putObject(key, data, contentType);
    info(`Uploaded ${key}`);
  };
  for (const file of new Set(all.flatMap(({ media }) => (media ? [media.file] : [])))) {
    const data = new Uint8Array(readFileSync(join(dir, 'media', file)));
    await put(mediaKey(file), data, MEDIA_TYPES[extname(file)].contentType);
  }
  const utf8 = new TextEncoder();
  await put('changelog.xml', utf8.encode(buildFeed(all)), 'application/rss+xml');
  await put('changelog.json', utf8.encode(buildChangelog(all)), 'application/json');
}
