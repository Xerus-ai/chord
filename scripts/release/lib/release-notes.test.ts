import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildChangelog,
  buildFeed,
  parseReleaseNotes,
  publishChangelog,
  readAllNotes,
  type ReleaseNotes,
} from './release-notes.ts';
import type { ReleaseStore } from './upload-order.ts';

/**
 * The website's changelog (devstation-i3y5.15): the notes of every release, published beside the
 * update manifests as changelog.json and changelog.xml.
 */
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const media = { type: 'image', file: 'app.jpg', alt: 'The app', width: 10, height: 5 } as const;
const notes = (version: string, date: string, extra: Partial<ReleaseNotes> = {}): ReleaseNotes => ({
  version,
  date,
  title: `Release ${version}`,
  summary: 'What changed.',
  highlights: [],
  improvements: [],
  fixes: ['A fix.'],
  ...extra,
});

/** A release-notes/ folder with these notes, and the picture `media` names. */
function createNotesDir(...all: ReleaseNotes[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-'));
  temps.push(dir);
  mkdirSync(join(dir, 'media'));
  writeFileSync(join(dir, 'media', 'app.jpg'), 'jpg');
  // The generated GitHub Release body sits in the same folder on the runner.
  writeFileSync(join(dir, 'v1.0.0.md'), '### Fixes');
  for (const n of all) writeFileSync(join(dir, `${n.version}.json`), JSON.stringify(n));
  return dir;
}

describe('parseReleaseNotes', () => {
  const text = (extra: object) => JSON.stringify({ ...notes('1.0.0', '2027-02-01'), ...extra });

  it.each([
    ['another version than its file name', { version: '1.0.1' }, /version/],
    ['no title', { title: ' ' }, /title/],
    ['a day that does not exist', { date: '2027-02-30' }, /date/],
    ['a bullet that is not text', { fixes: ['ok', 3] }, /fixes\[1\]/],
    [
      'a highlight without its paragraph',
      { highlights: [{ title: 'A' }] },
      /highlights\[0\]\.body/,
    ],
    ['a misspelt field', { improvments: [] }, /improvments/],
    [
      'a picture outside release-notes/media',
      { media: { ...media, file: '../a.jpg' } },
      /media\.file/,
    ],
    ['a picture without a size', { media: { ...media, width: 0 } }, /media\.width/],
    ['a character no feed may hold', { summary: 'a\u0008b' }, /summary/],
    ['nothing to say', { fixes: [] }, /nothing/],
  ])('refuses %s, naming it', (_what, extra, message) => {
    expect(() => parseReleaseNotes(text(extra), '1.0.0')).toThrow(message);
  });
});

describe('the published changelog', () => {
  it('lists every release, newest first, a stable release above a canary of the same day', () => {
    const dir = createNotesDir(
      notes('1.0.0-canary.2', '2027-01-08'),
      notes('1.0.0', '2027-02-01'),
      notes('1.1.0-canary.1', '2027-01-08'),
      notes('1.0.0-canary.10', '2027-01-08')
    );
    const doc = JSON.parse(buildChangelog(readAllNotes(dir)));

    expect(doc.releases.map((r: { version: string }) => r.version)).toEqual([
      '1.0.0',
      '1.1.0-canary.1',
      '1.0.0-canary.10',
      '1.0.0-canary.2',
    ]);
  });

  it("gives a picture the address the website serves the bucket's files at", () => {
    const doc = JSON.parse(buildChangelog([notes('1.0.0', '2027-02-01', { media })]));

    expect(doc.releases[0].media).toEqual({
      type: 'image',
      src: '/releases/notes-app.jpg',
      alt: 'The app',
      width: 10,
      height: 5,
    });
  });

  it('writes a feed whose text cannot break out of it', () => {
    const feed = buildFeed([
      notes('1.0.0', '2027-02-01', {
        title: 'Tabs & <panes>',
        summary: 'A "quoted" ]]> end.',
        fixes: ['`a < b` works.'],
      }),
    ]);

    // Every & starts an entity and every < a known tag: nothing of the notes is read as markup.
    expect(feed.match(/&(?!(amp|lt|gt|quot);)/)).toBeNull();
    const tags = new Set([...feed.matchAll(/<\/?([a-z:?]+)/gi)].map((m) => m[1]));
    expect([...tags].sort()).toEqual(
      [
        '?xml',
        'atom:link',
        'channel',
        'description',
        'guid',
        'item',
        'link',
        'pubDate',
        'rss',
        'title',
      ].sort()
    );
    expect(feed).toContain('<title>1.0.0: Tabs &amp; &lt;panes&gt;</title>');
    expect(feed).toContain('<link>https://chord.xerus.ai/changelog/1.0.0</link>');
    expect(feed).toContain('<pubDate>Mon, 01 Feb 2027 00:00:00 GMT</pubDate>');
  });

  it('uploads the pictures, then the feed, then changelog.json, so the page never lists a missing picture', async () => {
    const dir = createNotesDir(notes('1.0.0', '2027-02-01', { media }));
    const put: [string, string][] = [];
    const store: ReleaseStore = {
      objectExists: async () => false,
      putObject: async (key, _data, type) => put.push([key, type]),
    };
    await publishChangelog(store, dir);

    expect(put).toEqual([
      ['notes-app.jpg', 'image/jpeg'],
      ['changelog.xml', 'application/rss+xml'],
      ['changelog.json', 'application/json'],
    ]);
  });
});

describe("this repository's own notes", () => {
  const dir = join(import.meta.dirname, '..', '..', '..', 'release-notes');

  it('cover the version package.json names, so a release PR without notes fails its own CI', () => {
    // After the merge it is too late: that version could then never be released.
    const { version } = JSON.parse(readFileSync(join(dir, '..', 'package.json'), 'utf8'));
    expect(readAllNotes(dir).map((n) => n.version)).toContain(version);
  });

  it('are readable, and their pictures are here', () => {
    const all = readAllNotes(dir);
    expect(all.map((n) => n.version)).toContain('1.0.0-canary.1');
    for (const { media: m } of all) {
      if (m) expect(readFileSync(join(dir, 'media', m.file)).length).toBeGreaterThan(0);
    }
  });
});
