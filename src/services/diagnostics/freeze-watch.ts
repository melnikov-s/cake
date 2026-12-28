import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { Option, Schema } from "effect";
import type { Freeze } from "../../contracts/application/freezes";
import { codeLocation } from "../../utils/safe-error";
import type { WatchedWindow } from "./HostProcesses";
import { ownCode } from "./own-code.js";

/** What the watching thread found out about the main thread. */
const MainFreeze = Schema.Struct({
  startedAt: Schema.Number,
  seconds: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 31_536_000 })),
  code: Schema.Array(Schema.String.check(Schema.isPattern(codeLocation))).check(
    Schema.isMaxLength(6),
  ),
  busy: Schema.Boolean,
  ended: Schema.Boolean,
});
export interface MainFreeze extends Schema.Schema.Type<typeof MainFreeze> {}

export interface FreezeWatchInput {
  /** The main thread adds to the only element once a second. */
  readonly signals: Int32Array;
  readonly seconds: number;
  /** Exists only while the main thread is blocked. */
  readonly file: string;
  /** Cake's own directory, as `ownCode` takes it. */
  readonly roots: readonly string[];
}

export interface FreezeWatchOptions {
  readonly seconds: number;
  readonly file: string;
  readonly windows: () => readonly WatchedWindow[];
  /** Called again with the same ID when a freeze that was still going on has ended. */
  readonly onFreeze: (freeze: Freeze) => void;
  /** While Cake quits it may block, and nobody is waiting for it. */
  readonly quitting: () => boolean;
}

const TICK_MS = 1_000;
/** A window is asked again this many seconds after its last answer. */
const ASK_EVERY = 2;
/** A window that stays frozen is reported without waiting for its end. */
const REPORT_AFTER = 30;
const STACK_TIMEOUT_MS = 2_000;

/**
 * Cake's own directory as an address, which modules and windows have in a stack, and as a path.
 * Bundled files are in `out/`, source files that tests run in `src/`.
 */
function cakeRoots(module: string): readonly string[] {
  const end = Math.max(module.lastIndexOf("/out/"), module.lastIndexOf("/src/"));
  if (end < 0) return [];
  const root = module.slice(0, end + 1);
  return [root, fileURLToPath(root)];
}
const roots = cakeRoots(import.meta.url);

/** What the last run left behind when it was blocked and never recovered. */
export function takeUnfinishedFreeze(file: string): Freeze | undefined {
  try {
    const saved = Schema.decodeUnknownOption(Schema.fromJsonString(MainFreeze))(
      readFileSync(file, "utf8"),
    );
    rmSync(file, { force: true });
    return Option.getOrUndefined(Option.map(saved, fromMain));
  } catch {
    return undefined;
  }
}

const fromMain = ({ startedAt, ...freeze }: MainFreeze): Freeze => ({
  id: crypto.randomUUID(),
  at: new Date(startedAt).toISOString(),
  where: "main",
  ...freeze,
});

interface WindowState {
  readonly window: WatchedWindow;
  /** Seconds since the last answer, and since a question without one. */
  rested: number;
  unanswered: number;
  asked: boolean;
  cpuMs: number | undefined;
  code: readonly string[];
  reported: Freeze | undefined;
}

/** Watches the windows from the main thread. Counts seconds of its own, as the other thread does. */
function makeWindowWatch({ seconds, windows, onFreeze, quitting }: FreezeWatchOptions) {
  const states = new Map<number, WindowState>();
  const report = (state: WindowState, ended: boolean) => {
    if (state.unanswered < seconds || quitting()) return;
    const cpuMs = state.window.cpuMs();
    const used = cpuMs === undefined || state.cpuMs === undefined ? 0 : cpuMs - state.cpuMs;
    state.reported = {
      id: state.reported?.id ?? crypto.randomUUID(),
      at: state.reported?.at ?? new Date(Date.now() - state.unanswered * TICK_MS).toISOString(),
      where: "window",
      seconds: state.unanswered,
      code: state.code,
      // Measured from the second second on.
      busy: used >= ((state.unanswered - 1) * TICK_MS) / 2,
      ended,
    };
    onFreeze(state.reported);
  };
  const ask = (state: WindowState) => {
    state.asked = true;
    const answered = (alive: boolean) => {
      if (states.get(state.window.id) !== state) return;
      report(state, alive);
      Object.assign(state, {
        asked: false,
        rested: 0,
        unanswered: 0,
        cpuMs: undefined,
        code: [],
        reported: undefined,
      } satisfies Partial<WindowState>);
    };
    // A window that crashed or was reloaded does not answer either.
    void state.window.ask().then(
      () => answered(true),
      () => answered(false),
    );
  };
  const look = async (state: WindowState) => {
    const timeout = new Promise<undefined>((resolve) =>
      setTimeout(resolve, STACK_TIMEOUT_MS, undefined).unref(),
    );
    const stack = await Promise.race([state.window.stack(), timeout]).catch(() => undefined);
    if (state.asked && stack) state.code = ownCode(stack, roots);
  };
  return () => {
    const present = new Map(windows().map((window) => [window.id, window]));
    for (const [id, state] of states)
      if (!present.has(id)) {
        report(state, false);
        states.delete(id);
      }
    for (const [id, window] of present) {
      let state = states.get(id);
      if (!state)
        states.set(
          id,
          (state = {
            window,
            rested: ASK_EVERY,
            unanswered: 0,
            asked: false,
            cpuMs: undefined,
            code: [],
            reported: undefined,
          }),
        );
      if (!state.asked) {
        state.rested += 1;
        if (state.rested >= ASK_EVERY) ask(state);
        continue;
      }
      state.unanswered += 1;
      if (state.unanswered === 1) state.cpuMs = window.cpuMs();
      if (state.unanswered === Math.max(1, seconds - 2)) void look(state);
      if (state.unanswered === Math.max(REPORT_AFTER, seconds)) report(state, false);
    }
  };
}

/** Watches the main thread and Cake's windows until `stop`. */
export async function startFreezeWatch(options: FreezeWatchOptions) {
  const signals = new Int32Array(new SharedArrayBuffer(4));
  const watchWindows = makeWindowWatch(options);
  let watchingMain = false;
  let worker: Worker | undefined;
  try {
    // Loaded here, because Electron specs import this module without Vite's `?raw`.
    const [{ default: shared }, { default: program }] = await Promise.all([
      import("./own-code.js?raw"),
      import("./freeze-watch-program.js?raw"),
    ]);
    worker = new Worker(`${shared}\n${program}`, {
      eval: true,
      execArgv: ["--input-type=module"],
      name: "cake-freeze-watch",
      resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 2 },
      workerData: {
        signals,
        seconds: options.seconds,
        file: options.file,
        roots,
      } satisfies FreezeWatchInput,
    });
    watchingMain = true;
    worker.on("message", (freeze: MainFreeze) => {
      if (!options.quitting()) options.onFreeze(fromMain(freeze));
    });
    const ended = () => {
      watchingMain = false;
    };
    worker.on("error", ended);
    worker.on("exit", ended);
    worker.unref();
  } catch {
    // The windows are still watched, and the reading says that the main process is not.
  }
  const timer = setInterval(() => {
    Atomics.add(signals, 0, 1);
    watchWindows();
  }, TICK_MS);
  timer.unref();
  return {
    watchingMain: () => watchingMain,
    stop: async () => {
      clearInterval(timer);
      await worker?.terminate();
      rmSync(options.file, { force: true });
    },
  };
}
