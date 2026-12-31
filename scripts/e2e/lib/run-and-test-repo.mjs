/**
 * The scratch repository of `suites/run-and-test.mjs`: named run scripts that
 * leave their pid and how they ended in a `marks` folder outside every
 * checkout, a test script, and a teardown.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

const WEB_SCRIPT = `const fs = require('node:fs');
const path = require('node:path');
const marks = process.argv[2];
const port = Number(process.env.CHORD_PORT);
const server = require('node:http').createServer((req, res) => res.end('chord run e2e'));
server.listen(port, '127.0.0.1', () => {
  fs.writeFileSync(path.join(marks, 'web.pid'), String(process.pid));
  console.log('web listening on http://localhost:' + port);
});
process.on('SIGINT', () => {
  fs.writeFileSync(path.join(marks, 'web-graceful.txt'), 'stopped on Ctrl+C');
  server.close();
  process.exit(0);
});
`;

const WORKER_SCRIPT = `const fs = require('node:fs');
fs.writeFileSync(require('node:path').join(process.argv[2], 'worker.pid'), String(process.pid));
setInterval(() => console.log('worker tick'), 1000);
`;

/** origin (bare) with main = [readme, scripts, .chord.json]; the repo is a clone of it. */
export function createRunRepo() {
  const root = mkdtempSync(join(tmpdir(), 'chord-run-and-test-'));
  const marks = join(root, 'marks');
  mkdirSync(marks);
  const marksArg = marks.replace(/\\/g, '/');
  const origin = join(root, 'origin.git');
  const author = join(root, 'author');
  const repo = join(root, 'run-and-test');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, author);
  git(author, 'config', 'user.email', 'e2e@chord.invalid');
  git(author, 'config', 'user.name', 'Chord e2e');
  git(author, 'checkout', '-q', '-b', 'main');
  mkdirSync(join(author, 'scripts'));
  writeFileSync(join(author, 'README.md'), '# run and test\n');
  writeFileSync(join(author, 'scripts', 'web.cjs'), WEB_SCRIPT);
  writeFileSync(join(author, 'scripts', 'worker.cjs'), WORKER_SCRIPT);
  writeFileSync(join(author, 'scripts', 'test.cjs'), "console.log('tests ok');\n");
  const config = {
    scripts: {
      run: {
        web: `node scripts/web.cjs "${marksArg}"`,
        worker: `node scripts/worker.cjs "${marksArg}"`,
      },
      test: 'node scripts/test.cjs',
      teardown: `node -e "require('fs').writeFileSync('${marksArg}/teardown-ran.txt', process.env.CHORD_LANE_ID)"`,
    },
  };
  writeFileSync(join(author, '.chord.json'), `${JSON.stringify(config, null, 2)}\n`);
  git(author, 'add', '.');
  git(author, 'commit', '-q', '-m', 'scripts and team config');
  git(author, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, repo);
  git(repo, 'config', 'user.email', 'e2e@chord.invalid');
  git(repo, 'config', 'user.name', 'Chord e2e');
  return { root, repo, marks };
}
