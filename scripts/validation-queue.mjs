/* global process */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { constants } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { hasAncestor, mergeCheckProcess } from "./electron-process-cleanup.mjs";
import {
  electronCapturePath,
  electronQueueState,
  heavyQueueState,
  holdMergeCheckPlace,
  holdQueue,
  mergeCheckHoldsPlace,
  setElectronQueueCapacity,
  runElectronCommand,
} from "./electron-run-queue.mjs";

// Cake repository tooling only. Linked worktrees have different cwd/.git files
// but the same real Git common directory. Ignore HOME, TMPDIR and CAKE_HOME so
// isolated application profiles cannot accidentally create additional lanes.
export function validationQueuePath(cwd = process.cwd()) {
  if (process.platform === "win32")
    throw new Error("The validation queue currently requires macOS or Linux.");
  const git = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  });
  if (git.status !== 0) {
    // measure:session-switch builds a git-archive export with no .git metadata.
    // Only an already admitted ancestor may lend that export its identity.
    let inherited;
    try {
      inherited = JSON.parse(process.env.CAKE_VALIDATION_RUN ?? "null");
    } catch {
      /* no admission */
    }
    if (inherited?.path && isValidationRun(inherited.path)) return mainQueuePath(inherited.path);
    throw new Error("Validation requires a Cake Git checkout or an admitted ancestor.");
  }
  const identity = realpathSync(git.stdout.trim());
  const hash = createHash("sha256").update(identity).digest("hex").slice(0, 24);
  const directory = join("/tmp", `cake-validation-${process.getuid()}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, `${hash}.sqlite`);
}

// Checks that finish in seconds would otherwise wait minutes for a long run to
// release a slot. Each of these lanes has a registry of its own, so worktrees with
// older scripts, which only know the main registry, keep counting it correctly.
const sideLanes = {
  // `tsrs` peaks at about 1.3 GB.
  typecheck: { capacity: 2 },
  // `tsc` peaks at 5 GB; two at once brought a 16 GB Mac to a memory warning. Older scripts run
  // their typechecks, also with `tsc`, in the registry named "quick", so this name must stay.
  tsc: { capacity: 1, registry: "quick" },
  // Format, lint, Knip and listing tests. Each takes seconds and peaks at 1 GB or less, so
  // both slots together add at most 2 GB.
  light: { capacity: 2 },
  // A few named test files. One worker each, so both slots together add no more
  // workers than one ordinary test run.
  focused: { capacity: 2, env: { VITEST_MAX_WORKERS: "1" } },
  // The build a screenshot starts. Screenshots themselves have no limit. A build peaks at
  // 1.7 GB for a few seconds; four at once brought a 16 GB Mac to a memory warning.
  captureBuild: { capacity: 2 },
  // The steps of Cake's merge check start at once, except a typecheck. Meanwhile the check has a
  // place in the main lane, so that sessions have one less.
  merge: { unlimited: true },
};
const registryName = (lane) => sideLanes[lane].registry ?? lane;
const sideSuffix = new RegExp(
  `\\.(${Object.keys(sideLanes).map(registryName).join("|")})\\.sqlite$`,
);

function mainQueuePath(path) {
  return path.replace(sideSuffix, ".sqlite");
}
export function sideQueuePath(lane, path = validationQueuePath()) {
  return mainQueuePath(path).replace(/\.sqlite$/, `.${registryName(lane)}.sqlite`);
}

export function validationQueueState(path = validationQueuePath()) {
  return electronQueueState(path, true);
}
export function sideQueueState(lane, path = validationQueuePath()) {
  return electronQueueState(sideQueuePath(lane, path), true, sideLanes[lane].capacity);
}
/** The heavy jobs among those of the main lane. */
export function heavyState(path = validationQueuePath()) {
  return heavyQueueState(mainQueuePath(path));
}
export function mergeCheckState(path = validationQueuePath()) {
  return { holdsPlace: mergeCheckHoldsPlace(mainQueuePath(path)) };
}
/**
 * Waits until no check, build, test or screenshot of this repository runs, and keeps new ones
 * waiting until the returned function is called. A merge check has packages of its own, so it goes on.
 * The order matters: a run in the main lane can start a screenshot, and a screenshot its build.
 */
export async function holdChecks({
  path = validationQueuePath(),
  capturePath = electronCapturePath(),
  deadline = Infinity,
  onWait,
} = {}) {
  if (isValidationRun(path)) throw new Error("This cannot run inside a check: it waits for all.");
  const side = (lane) => [
    sideQueuePath(lane, path),
    { validation: true, capacity: sideLanes[lane].capacity },
  ];
  const held = [];
  const release = () => {
    for (const end of held.splice(0)) end();
  };
  try {
    for (const [queue, options] of [
      [mainQueuePath(path), { validation: true }],
      side("typecheck"),
      side("tsc"),
      side("light"),
      side("focused"),
      [capturePath, {}],
      side("captureBuild"),
    ])
      held.push(await holdQueue(queue, { ...options, deadline, onWait }));
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
export function setValidationQueueCapacity(capacity, path = validationQueuePath()) {
  return setElectronQueueCapacity(capacity, path, true);
}

// An inherited flag alone is insufficient: it must name this repository's
// admission, in any lane, and a live ancestor. Cross-repository nested commands
// still queue.
export function isValidationRun(path = validationQueuePath()) {
  let marker;
  try {
    marker = JSON.parse(process.env.CAKE_VALIDATION_RUN ?? "null");
  } catch {
    return false;
  }
  if (!marker?.path || mainQueuePath(marker.path) !== mainQueuePath(path)) return false;
  if (!Number.isSafeInteger(marker.owner) || marker.owner <= 1) return false;
  if (!hasAncestor(marker.owner)) return false;
  let db;
  try {
    db = new DatabaseSync(marker.path, { readOnly: true, timeout: 5_000 });
    return Boolean(
      db
        .prepare(`SELECT requests.id FROM requests JOIN admissions
          ON requests.id = request_id WHERE group_id = ?`)
        .get(marker.owner),
    );
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

// Used inside an admitted workflow; children remain in the supervisor's group.
// No shell interpolation: arguments and inherited stdin/stdout/stderr are exact.
export function runInherited(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: "inherit",
    });
    const interrupt = () => child.kill("SIGINT");
    const terminate = () => child.kill("SIGTERM");
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    const cleanup = () => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
    };
    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolve(signal ? 128 + constants.signals[signal] : (code ?? 1));
    });
  });
}

const hasRoom = ({ running, queued, capacity }) => running + queued < capacity;

// A few test files may also run in the main lane, so they don't wait while it has free slots.
function chooseLane(lane, path) {
  return lane === "focused" &&
    !hasRoom(sideQueueState(lane, path)) &&
    hasRoom(validationQueueState(path))
    ? "main"
    : lane;
}

// A typecheck keeps to the limit of its lane in a merge check too, but goes first in line.
// `heavy` jobs in the main lane also keep to a limit of their own.
export async function runValidationCommand(command, args, options = {}) {
  const path = options.queuePath ?? validationQueuePath(options.cwd);
  const priority = options.priority ?? 1;
  if (![0, 1, 2].includes(priority)) throw new Error("Validation priority must be 0, 1 or 2.");
  if (isValidationRun(path)) return runInherited(command, args, options);
  const mergeCheck = mergeCheckProcess();
  if (mergeCheck) holdMergeCheckPlace(mainQueuePath(path), mergeCheck);
  const lane =
    mergeCheck && !["typecheck", "tsc"].includes(options.lane)
      ? "merge"
      : chooseLane(options.lane, path);
  const side = sideLanes[lane];
  return runElectronCommand(command, args, {
    ...options,
    ...(side?.env && { env: { ...(options.env ?? process.env), ...side.env } }),
    queuePath: side ? sideQueuePath(lane, path) : path,
    unlimited: side?.unlimited,
    first: mergeCheck !== undefined,
    // Unlike automated Electron runs, compilation has no arbitrary deadline.
    timeoutMs: Infinity,
    validation: {
      priority,
      label: options.label ?? command,
      heavy: !side && options.heavy === true,
      ...(side && { lane, capacity: side.capacity }),
    },
  });
}
