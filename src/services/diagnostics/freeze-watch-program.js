import { rmSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { parentPort, workerData } from "node:worker_threads";

/**
 * Watches the main thread from a thread of its own, which still runs when the main thread is
 * blocked. It counts its own seconds without a sign of life, not the clock: both threads stop
 * while the computer sleeps, so sleep is never a freeze.
 *
 * Cake starts this file from its source text, so it can import nothing but Node's modules. It is
 * JavaScript because Node's TypeScript support takes 19 MB in the thread that uses it.
 *
 * @type {import("./freeze-watch").FreezeWatchInput}
 */
const { signals, seconds, file, root } = workerData;
const TICK_MS = 1_000;
/** Early enough that a freeze which reaches the limit has been looked at. */
const LOOK_AFTER = Math.max(1, seconds - 2);
/** Runs on top of whatever the main thread is doing, so the stack below it is what blocks. */
const readStack = `(() => {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 30;
  try { return new Error().stack } finally { Error.stackTraceLimit = limit }
})()`;

/** Only code of Cake, its packages and Node: evaluated code and other files are never written down. */
const ownCode = (/** @type {string} */ stack) =>
  stack
    .split("\n")
    .map((line) => line.replace("file://", "").replace(root, ""))
    .filter((line) => /[\s(](?:(?:out|src|node_modules)\/|node:)/.test(line))
    .join("\n");

/**
 * V8 answers between two steps of running JavaScript. A blocking call into native code answers
 * the moment it returns to its caller. A thread that is not running JavaScript has no stack.
 */
async function lookAtMainThread() {
  const session = new Session();
  try {
    session.connectToMainThread();
    const { result } = await session.post("Runtime.evaluate", {
      expression: readStack,
      returnByValue: true,
    });
    return ownCode(String(result.value));
  } catch {
    return "";
  } finally {
    session.disconnect();
  }
}

/**
 * @typedef {object} Pause
 * @property {number} startedAt
 * @property {NodeJS.CpuUsage} cpuBefore
 * @property {number} missed
 * @property {string} stack
 * @property {Promise<void> | undefined} looked
 */
/** @type {Pause | undefined} */
let pause;
let lastSignal = -1;
let cpuAtSignal = process.cpuUsage();

/**
 * @param {Pause} pause
 * @param {boolean} ended
 * @returns {import("./freeze-watch").MainFreeze}
 */
const describe = ({ startedAt, cpuBefore, missed, stack }, ended) => {
  const { user, system } = process.cpuUsage(cpuBefore);
  return {
    startedAt,
    seconds: missed,
    stack,
    busy: (user + system) / 1_000 >= (missed * TICK_MS) / 2,
    ended,
  };
};

/** For a Cake that is closed by force before it recovers, when nothing else could tell. */
function remember(/** @type {Pause} */ current) {
  try {
    writeFileSync(file, JSON.stringify(describe(current, false)), { mode: 0o600 });
  } catch {
    // The freeze is still reported if it ends.
  }
}

async function finish(/** @type {Pause} */ current) {
  const freeze = describe(current, true);
  await current.looked;
  rmSync(file, { force: true });
  parentPort?.postMessage({ ...freeze, stack: current.stack });
}

setInterval(() => {
  const signal = Atomics.load(signals, 0);
  if (signal !== lastSignal) {
    lastSignal = signal;
    cpuAtSignal = process.cpuUsage();
    if (pause && pause.missed >= seconds) void finish(pause);
    pause = undefined;
    return;
  }
  pause ??= {
    startedAt: Date.now() - TICK_MS,
    cpuBefore: cpuAtSignal,
    missed: 0,
    stack: "",
    looked: undefined,
  };
  const current = pause;
  current.missed += 1;
  if (current.missed === LOOK_AFTER)
    current.looked = lookAtMainThread().then((stack) => {
      current.stack = stack;
      if (current === pause && current.missed >= seconds) remember(current);
    });
  // Once at the limit and once a minute later, for a freeze that never ends.
  if (current.missed === seconds || current.missed === seconds + 60) remember(current);
}, TICK_MS);
