/**
 * Ends several terminals at the same moment, round after round, and says so when every one of them
 * ended as told (terminals-exit-together.test.ts). Its own process, because the fault it looks for
 * ends the process it happens in.
 *
 * Usage: node exit-together.cjs exits|resize|kill
 *   exits   only the terminals' own exit threads run
 *   resize  meanwhile this thread resizes a terminal that has already exited, and starts one
 *   kill    the same, closing it instead
 */
const nodePty = require('node-pty');

const MODE = process.argv[2];
const TERMINALS = 8;
/** Unpatched, the exits alone crashed in 11 of 12 runs of 40 rounds; the others in the first few. */
const ROUNDS = { exits: 40, resize: 8, kill: 8 }[MODE];
if (!ROUNDS) throw new Error(`unknown mode ${MODE}`);
/** How long this thread keeps calling: longer than the shells take to be gone. */
const CALL_MS = 40;
/** What a shell ended by process.kill reports on Windows. */
const KILLED_EXIT_CODE = 1;

const exitCodes = [];

function startShell() {
  const terminal = nodePty.spawn('cmd.exe', ['/d', '/q', '/k'], {
    cols: 80,
    rows: 24,
    cwd: __dirname,
    env: process.env,
  });
  exitCodes.push(new Promise((resolve) => terminal.onExit(({ exitCode }) => resolve(exitCode))));
  return terminal;
}

/** The prompt is out, so the shell runs and its exit thread waits on it. */
const isUp = (terminal) =>
  new Promise((resolve) => {
    const listener = terminal.onData(() => {
      listener.dispose();
      resolve();
    });
  });

/** The shell itself has exited; `onExit` would wait another second for output. */
async function hasExited(terminal) {
  while (terminal._agent.exitCode === undefined) await new Promise((r) => setTimeout(r, 5));
}

function callFor(ms, exited) {
  const { _ptyNative: native, _pty: id } = exited._agent;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (MODE === 'resize') native.resize(id, 80, 24, false);
    else native.kill(id, false);
  }
}

async function main() {
  const exited = startShell();
  await isUp(exited);
  process.kill(exited.pid);
  await hasExited(exited);

  for (let round = 1; round <= ROUNDS; round += 1) {
    const terminals = Array.from({ length: TERMINALS }, startShell);
    await Promise.all(terminals.map(isUp));
    for (const terminal of terminals) process.kill(terminal.pid);
    if (MODE !== 'exits') {
      callFor(CALL_MS / 2, exited);
      const started = startShell();
      callFor(CALL_MS / 2, exited);
      await isUp(started);
      process.kill(started.pid);
      await hasExited(started);
    }
    await Promise.all(terminals.map(hasExited));
    console.log(`round ${round}`);
  }

  const wrong = (await Promise.all(exitCodes)).filter((code) => code !== KILLED_EXIT_CODE);
  if (wrong.length > 0) throw new Error(`terminals that ended by themselves: ${wrong}`);
  console.log('every terminal exited');
  process.exit(0);
}

void main();
