import { basename } from "node:path";

/** Workers of one run. The rest of the shared limit stays free for other sessions' runs. */
export const suiteWorkers = 4;

/**
 * Specs that need the machine to themselves: they measure time or resources, or test the power
 * state, process identity and launch tooling of the computer. They run one at a time after all
 * other specs. Foreground and performance tests have their own configs with one worker.
 */
export const serialSpecs = new Set([
  "electron-run-queue.smoke.spec.ts",
  "keep-awake.smoke.spec.ts",
  "orphaned-runner.smoke.spec.ts",
  "performance-navigation.smoke.spec.ts",
  "process-use.smoke.spec.ts",
  "project-chat-first-render.smoke.spec.ts",
  "project-chat-streaming.smoke.spec.ts",
  "resource-monitors.smoke.spec.ts",
  "resource-use.smoke.spec.ts",
  "single-instance.smoke.spec.ts",
  // Measures startup against delayed recovery, and needs the display's global shortcut.
  "startup-errors.smoke.spec.ts",
  "visible-transcript-streaming.smoke.spec.ts",
]);

const optionsWithValue = new Set([
  "-c",
  "--config",
  "-g",
  "--grep",
  "-gv",
  "--grep-invert",
  "--global-timeout",
  "-j",
  "--workers",
  "--max-failures",
  "--only-changed",
  "--output",
  "--project",
  "--repeat-each",
  "--reporter",
  "--retries",
  "--shard",
  "--timeout",
  "--trace",
  "--tsconfig",
]);
/** They pick tests, not files, so the files alone don't say what will run. */
const testFilters =
  /^(-g|--grep|-gv|--grep-invert|--last-failed|--only-changed|--project|--shard)$/;

interface SuiteProject {
  readonly name: string;
  readonly testMatch: string[];
  readonly workers?: number;
  readonly teardown?: string;
}

/**
 * How `playwright test <args>` runs the specs in `files`: Playwright's arguments without the
 * worker count, the most workers it can use, and its projects.
 */
export function electronSuite(
  args: readonly string[],
  files: readonly string[],
): { args: string[]; workers: number; projects: SuiteProject[] } {
  const kept: string[] = [];
  const names: RegExp[] = [];
  let limit = suiteWorkers;
  let filtered = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const [option = "", inline] = arg.startsWith("-") ? arg.split(/=(.*)/s) : [];
    const value = inline ?? (optionsWithValue.has(option) ? args[++index] : undefined);
    if (option === "-j" || option === "--workers") {
      limit = Math.max(1, Math.floor(Number(value)) || 1);
      continue;
    }
    kept.push(...(inline === undefined && value !== undefined ? [arg, value] : [arg]));
    if (testFilters.test(option)) filtered = true;
    // Another config extends this one and runs serially.
    if (option === "-c" || option === "--config") limit = 1;
    // Playwright reads a file argument the same way: a pattern, with an optional line and column.
    if (!option) names.push(new RegExp(arg.replace(/(:\d+){1,2}$/, ""), "i"));
  }
  const chosen = names.length
    ? files.filter((file) => names.some((name) => name.test(file)))
    : files;
  const serial = chosen.filter((file) => serialSpecs.has(basename(file)));
  const parallel = chosen.filter((file) => !serialSpecs.has(basename(file)));
  const workers = Math.min(limit, Math.max(parallel.length, 1));
  if (!parallel.length)
    return {
      args: kept,
      workers: 1,
      projects: [{ name: "serial", testMatch: serial, workers: 1 }],
    };
  if (!serial.length)
    return { args: kept, workers, projects: [{ name: "parallel", testMatch: parallel }] };
  // Playwright ignores test filters for a teardown project, so such a run gets no order, and one
  // worker keeps its serial specs alone.
  if (filtered)
    return { args: kept, workers: 1, projects: [{ name: "all", testMatch: [...chosen] }] };
  return {
    args: kept,
    workers,
    projects: [
      // Unlike a dependent project, a teardown project also runs after failures.
      { name: "parallel", testMatch: parallel, teardown: "serial" },
      { name: "serial", testMatch: serial, workers: 1 },
    ],
  };
}
