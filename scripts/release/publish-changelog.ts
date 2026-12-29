import { S3mini } from 's3mini';
import { r2Endpoint, requireEnv } from './lib/config.ts';
import { step } from './lib/log.ts';
import { NOTES_DIR, publishChangelog } from './lib/release-notes.ts';

/**
 * release.yml's changelog job (devstation-i3y5.15): the website's changelog and its feed, from every
 * release's notes at the release commit. A rerun writes the same files again; rerunning an older
 * release takes the later ones off the page, until the newest release's job runs again.
 */
step('Publishing the website changelog to R2');
await publishChangelog(
  new S3mini({
    accessKeyId: requireEnv('R2_ACCESS_KEY_ID'),
    secretAccessKey: requireEnv('R2_SECRET_ACCESS_KEY'),
    endpoint: r2Endpoint(),
    region: 'auto',
  }),
  NOTES_DIR
);
