import { afterEach, describe, expect, it } from 'vitest';
import {
  createReleasedRepo,
  NO_CI_ASKED,
  NO_HEALTH,
  notesFile,
  RELEASE,
  releaseFiles,
  removeTempRepos,
  type Files,
} from './_testing/release-repo.ts';
import { readReleaseDecision } from './release-preflight.ts';

/**
 * The website's changelog is filled by each release (devstation-i3y5.15), so a release that has
 * nothing to show there stops in preflight: before its tag, its builds and its upload.
 */
afterEach(removeTempRepos);

const release = (notes: Files) => {
  const r = createReleasedRepo();
  const head = r.mergePr(
    'release/v1.1.0',
    [[RELEASE('v1.1.0'), releaseFiles('1.1.0', ['v1.1.0', 'v1.0.0'])]],
    notes
  );
  // NO_HEALTH: a refusal comes before the live server is asked anything.
  return readReleaseDecision(r.repo, head, NO_HEALTH, NO_CI_ASKED);
};
const media = { type: 'image', file: 'app.jpg', alt: 'The app', width: 10, height: 5 };

describe('readReleaseDecision: the release has notes for the website', () => {
  it('refuses a release without notes for its version, naming the file to write', async () => {
    await expect(release({ 'docs/a.md': 'a' })).rejects.toThrow('release-notes/1.1.0.json');
  });

  it('refuses notes the website could not read', async () => {
    await expect(release(notesFile('1.1.0', { title: '' }))).rejects.toThrow(/1\.1\.0.*title/);
  });

  it('refuses a file the publish step could not parse: one with a byte order mark', async () => {
    const [[path, text]] = Object.entries(notesFile('1.1.0'));
    await expect(release({ [path]: `\uFEFF${text}` })).rejects.toThrow(/JSON/);
  });

  it('refuses a picture that is not in the repository', async () => {
    await expect(release(notesFile('1.1.0', { media }))).rejects.toThrow(
      'release-notes/media/app.jpg'
    );
  });

  it('refuses beside notes of a version that was never released, which would be published too', async () => {
    await expect(release({ ...notesFile('1.1.0'), ...notesFile('1.2.0') })).rejects.toThrow(
      /1\.2\.0.*never released/
    );
  });

  it('releases with its notes, its picture and the notes of an earlier release', async () => {
    const r = createReleasedRepo();
    const head = r.mergePr(
      'release/v1.1.0',
      [[RELEASE('v1.1.0'), releaseFiles('1.1.0', ['v1.1.0', 'v1.0.0'])]],
      {
        ...notesFile('1.0.0'),
        ...notesFile('1.1.0', { media }),
        'release-notes/media/app.jpg': 'jpg',
      }
    );

    await expect(
      readReleaseDecision(r.repo, head, async () => 'v1.0.0', NO_CI_ASKED)
    ).resolves.toMatchObject({ release: true, tag: 'v1.1.0' });
  });
});

describe('readReleaseDecision: the CHANGELOG section holds what this release brings', () => {
  const ENTRY = '- **main:** in canary one (t-3)';
  /** v1.1.0-canary.1 lists its fix; then `tag` is released with `lines` as its section. */
  function releaseAfterCanary(tag: string, lines: string[]) {
    const r = createReleasedRepo();
    const canary = `## v1.1.0-canary.1 (2026-11-18)\n\n### Fixes\n\n${ENTRY}\n`;
    r.mergePr('fix/one', [['fix(main): in canary one (t-3)', { 'src/main/one.ts': '1\n' }]]);
    r.tag('v1.1.0-canary.1', r.commit('chore: canary one (t-4)', { 'CHANGELOG.md': canary }));
    r.mergePr('fix/two', [['fix(main): in canary two (t-5)', { 'src/main/two.ts': '2\n' }]]);
    const version = tag.slice(1);
    const section = `# Changelog\n\n## ${tag} (2026-11-19)\n\n### Fixes\n\n${lines.join('\n')}\n`;
    const head = r.mergePr(`release/${tag}`, [
      [RELEASE(tag), { ...releaseFiles(version), 'CHANGELOG.md': `${section}\n${canary}` }],
    ]);
    return readReleaseDecision(r.repo, head, async () => 'v1.0.0', NO_CI_ASKED);
  }
  const NEW = '- **main:** in canary two (t-5)';

  it('refuses a canary that repeats an entry of the canary before it, naming the entry', async () => {
    await expect(releaseAfterCanary('v1.1.0-canary.2', [ENTRY, NEW])).rejects.toThrow(
      /v1\.1\.0-canary\.2 repeats 1 .*\n.*in canary one/
    );
  });

  it('releases a canary with its own entries, and a stable release with those of its canaries', async () => {
    await expect(releaseAfterCanary('v1.1.0-canary.2', [NEW])).resolves.toMatchObject({
      release: true,
    });
    await expect(releaseAfterCanary('v1.1.0', [ENTRY, NEW])).resolves.toMatchObject({
      release: true,
    });
  });
});
