/**
 * Ends several terminals at the same moment, a few rounds long, and says so when every one of them
 * ended as told (terminals-exit-together.test.ts). Its own process, because the fault it looks for
 * ends the process it happens in, and a short one: node-pty keeps a worker thread and a conhost.exe
 * for every terminal that has exited until the process ends (devstation-tv8n.294).
 *
 * Usage: node exit-together.cjs exits|resize|close
 *   exits   only the terminals' own exit threads run
 *   resize  meanwhile this thread resizes terminals, live ones and one that has exited
 *   close   the same, closing them; both also start a terminal
 */
const nodePty = require('node-pty');

const MODE = process.argv[2];
if (!['exits', 'resize', 'close'].includes(MODE)) throw new Error(`unknown mode ${MODE}`);
const TERMINALS = 8;
const LIVE_TERMINALS = 2;
/** At most 37 terminals in all, to keep the memory small. */
const ROUNDS = MODE === 'exits' ? 4 : 3;
/** How long this thread keeps calling: longer than the shells take to be gone. */
const CALL_MS = 40;
/** What a shell reports on Windows after process.kill, and after its console was closed. */
const KILLED = 1;
const CONSOLE_CLOSED = 0xc000013a | 0;

/** One check per terminal: what is wrong with how it ended, or nothing. */
const endings = [];

function startShell(expected = KILLED) {
  const terminal = nodePty.spawn('cmd.exe', ['/d', '/q', '/k'], {
    cols: 80,
    rows: 24,
    cwd: __dirname,
    env: process.env,
  });
  endings.push(
    new Promise((resolve) =>
      terminal.onExit(({ exitCode }) =>
        resolve(exitCode === expected ? [] : [`exit code ${exitCode}, expected ${expected}`])
      )
    )
  );
  return terminal;
}

/** Its console has written something, if only its set-up codes: the shell was started. */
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

/** Calls for a terminal that is off the list already: the list is searched, nothing is changed. */
function callFor(ms, { _agent: exited }) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (MODE === 'resize') exited._ptyNative.resize(exited._pty, 80, 24, false);
    else exited._ptyNative.kill(exited._pty, false);
  }
}

/** As the app does it: conpty-internals.ts `closeConptyConsole`. */
function closeConsole({ _agent: live }) {
  live._ptyNative.kill(live._pty, false);
  live._conoutSocketWorker.dispose();
}

async function main() {
  const exited = startShell();
  await isUp(exited);
  process.kill(exited.pid);
  await hasExited(exited);

  for (let round = 1; round <= ROUNDS; round += 1) {
    const terminals = Array.from({ length: TERMINALS }, () => startShell());
    const live =
      MODE === 'exits'
        ? []
        : Array.from({ length: LIVE_TERMINALS }, () =>
            startShell(MODE === 'close' ? CONSOLE_CLOSED : KILLED)
          );
    await Promise.all([...terminals, ...live].map(isUp));
    for (const terminal of terminals) process.kill(terminal.pid);
    if (MODE !== 'exits') {
      callFor(CALL_MS / 2, exited);
      for (const terminal of live) {
        if (MODE === 'resize') terminal.resize(100, 30);
        else closeConsole(terminal);
      }
      const started = startShell();
      callFor(CALL_MS / 2, exited);
      await isUp(started);
      process.kill(started.pid);
      if (MODE === 'resize') for (const terminal of live) process.kill(terminal.pid);
      await Promise.all([started, ...live].map(hasExited));
    }
    await Promise.all(terminals.map(hasExited));
    console.log(`round ${round}`);
  }

  const wrong = (await Promise.all(endings)).flat();
  if (wrong.length > 0) throw new Error(wrong.join('\n'));
  console.log(`all ${endings.length} terminals ended as told`);
  process.exit(0);
}

void main();
