/**
 * Starts terminals that all exit at the same moment, round after round, and says so when the last
 * round is over (terminals-exit-together.test.ts). Its own process, because the fault it looks for
 * ends the process it happens in.
 */
const nodePty = require('node-pty');

const TERMINALS = 12;
const ROUNDS = 10;
/** Long enough for every terminal of a round to have started before the first one exits. */
const START_MS = 1_500;

/** Sleeps to just before the moment, then spins to it: a timer alone spreads the exits. */
const exitAt = (at) =>
  `setTimeout(() => { while (Date.now() < ${at}); process.reallyExit(0); }, ${at} - Date.now() - 15)`;

function runTerminal(at) {
  return new Promise((resolve) => {
    const terminal = nodePty.spawn(process.execPath, ['-e', exitAt(at)], {
      cols: 80,
      rows: 24,
      cwd: __dirname,
      env: process.env,
    });
    terminal.onExit(resolve);
  });
}

async function main() {
  for (let round = 0; round < ROUNDS; round += 1) {
    const at = Date.now() + START_MS;
    await Promise.all(Array.from({ length: TERMINALS }, () => runTerminal(at)));
    console.log(`round ${round + 1}`);
  }
  console.log('every terminal exited');
  process.exit(0);
}

void main();
