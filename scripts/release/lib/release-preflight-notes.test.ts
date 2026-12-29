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
