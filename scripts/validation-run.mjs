/* global process, console */
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { lockCheckout } from "./checkout-lock.mjs";
import { captureWork } from "./visual-capture/arguments.ts";
import { isValidationRun, runInherited, runValidationCommand } from "./validation-queue.mjs";

/** What `pnpm lint` gives to Oxlint. `pnpm check` lints the changed files among these. */
export const oxlintPaths = [
  "src",
  "tests/fixtures/scripted-integration.ts",
  "tests/fixtures/queued-integration.ts",
  "tests/fixtures/rich-integration.ts",
];

// One source of truth for maintained validation commands. Steps are sequential;
// nested pnpm scripts inherit the same admission. Extra CLI args go to the final
// step, matching the old shell-script semantics without quoting/interpolation.
// `out` says that a command writes or reads this checkout's build, which it then has to itself
// or shares with other readers.
export const validationCommands = {
  build: { out: "writes", priority: 2, steps: [["node", "scripts/build.mjs", "full"]] },
  "build:slim": { out: "writes", priority: 2, steps: [["node", "scripts/build.mjs", "slim"]] },
  "dist:mac": {
    out: "writes",
    priority: 2,
    steps: [
      ["pnpm", "build"],
      ["pnpm", "package:mac"],
    ],
  },
  "package:mac": { out: "writes", priority: 2, steps: [["node", "scripts/package-mac.mjs"]] },
  "build:dictation": {
    out: "writes",
    priority: 2,
    steps: [["node", "scripts/build-dictation.mjs"]],
  },
  "build:speech": { out: "writes", priority: 2, steps: [["node", "scripts/build-speech.mjs"]] },
  "build:server": {
    out: "writes",
    priority: 2,
    steps: [
      ["node", "scripts/build-server.mjs"],
      ["vite", "build", "--config", "vite.browser.config.ts"],
    ],
  },
  "build:browser": {
    out: "writes",
    priority: 2,
    steps: [["vite", "build", "--config", "vite.browser.config.ts"]],
  },
  format: { lane: "light", priority: 0, steps: [["oxfmt", "."]] },
  "format:check": { lane: "light", priority: 0, steps: [["oxfmt", "--check", "."]] },
  // `split`: each of its steps waits in its own lane, as in `check:merge`.
  check: { split: true, priority: 0, steps: [["node", "scripts/check.mjs"]] },
  lint: {
    lane: "light",
    priority: 1,
    steps: [
      ["pnpm", "lint:oxlint"],
      ["pnpm", "lint:electron-specs"],
      ["pnpm", "lint:knip"],
    ],
  },
  // Fails when an Electron spec cannot be loaded. The list goes to stdout, errors to stderr.
  "lint:electron-specs": {
    lane: "light",
    priority: 1,
    steps: [["sh", "-c", "playwright test --list > /dev/null"]],
  },
  "lint:knip": { lane: "light", priority: 1, steps: [["knip"]] },
  "lint:oxlint": {
    lane: "light",
    priority: 0,
    steps: [
      ["node", "scripts/test-time.mjs"],
      // One worker keeps the types of the whole program, about 4 GB. That is all Node allows itself.
      [
        "node",
        "--max-old-space-size=8192",
        "node_modules/oxlint/bin/oxlint",
        "--threads=1",
        ...oxlintPaths,
      ],
    ],
  },
  "lint:anti-slop:audit": { lane: "light", priority: 1, steps: [["oxlint", "--threads=1", "."]] },
  "theme:build": {
    priority: 1,
    steps: [
      ["node", "scripts/generate-vscode-theme.mjs"],
      ["oxfmt", "src/assets/vscode-companion/themes"],
    ],
  },
  test: { priority: 2, steps: [["vitest", "run"]] },
  // `split`: every step waits in its own lane. In one admission for all, the typecheck would run
  // beside that of another job, and in the typecheck lane the tests would hold up all others.
  "check:merge": {
    split: true,
    priority: 2,
    steps: [
      ["pnpm", "format:check"],
      ["pnpm", "lint"],
      ["pnpm", "typecheck"],
      ["pnpm", "test:merge"],
    ],
  },
  // The daily check of main. A later step also says something when an earlier one fails.
  "check:main": {
    split: true,
    priority: 2,
    keepGoing: true,
    steps: [
      ["pnpm", "format:check"],
      ["pnpm", "lint"],
      ["pnpm", "typecheck"],
      ["pnpm", "test:merge", "--record"],
    ],
  },
  "test:merge": { out: "writes", priority: 2, steps: [["node", "scripts/merge-check.ts"]] },
  "test:affected": { priority: 2, steps: [["node", "scripts/affected-tests.ts"]] },
  "test:integration": {
    out: "writes",
    priority: 2,
    steps: [["vitest", "run", "--config", "vitest.integration.config.ts"]],
  },
  "test:validation": {
    priority: 0,
    steps: [
      [
        "node",
        "--test",
        "--test-concurrency=1",
        "tests/tooling/validation-queue.test.mjs",
        "tests/tooling/check.test.mjs",
        "tests/tooling/effect-tooling.test.mjs",
        "tests/tooling/test-time.test.mjs",
        "tests/tooling/typecheck.test.mjs",
        "tests/tooling/update-packages.test.mjs",
      ],
    ],
  },
  "test:dictation:native": {
    priority: 2,
    steps: [
      [
        "swift",
        "run",
        "--package-path",
        "native/dictation",
        "-c",
        "release",
        "dictation-protocol-tests",
      ],
    ],
  },
  "test:electron": {
    out: "writes",
    priority: 2,
    steps: [
      ["pnpm", "build:slim"],
      ["node", "scripts/build-server.mjs"],
      // With one worker the whole suite outlasts the default 30-minute Electron run deadline.
      ["env", "CAKE_ELECTRON_RUN_TIMEOUT_MINUTES=180", "playwright", "test"],
    ],
  },
  "test:electron:full": {
    out: "writes",
    priority: 2,
    steps: [
      ["pnpm", "build"],
      ["node", "scripts/build-server.mjs"],
      // With one worker the whole suite outlasts the default 30-minute Electron run deadline.
      ["env", "CAKE_ELECTRON_RUN_TIMEOUT_MINUTES=180", "playwright", "test"],
    ],
  },
  "test:electron:run": { out: "reads", priority: 2, steps: [["playwright", "test"]] },
  "test:packaged": {
    out: "reads",
    priority: 2,
    steps: [["playwright", "test", "tests/electron/packaged-app.smoke.spec.ts"]],
  },
  "perf:collect": {
    out: "writes",
    priority: 2,
    steps: [["node", "scripts/performance/user-performance.ts", "collect"]],
  },
  "perf:check": {
    out: "writes",
    priority: 2,
    steps: [["node", "scripts/performance/user-performance.ts", "check"]],
  },
  "measure:session-churn": {
    out: "writes",
    priority: 2,
    steps: [["node", "scripts/measure-session-churn.ts"]],
  },
  "measure:session-switch": {
    out: "writes",
    priority: 2,
    steps: [["node", "scripts/measure-session-switching.mjs"]],
  },
  "measure:session-references": {
    priority: 2,
    steps: [["node", "scripts/measure-session-references.mjs"]],
  },
  "measure:session-list": { priority: 2, steps: [["node", "scripts/measure-session-list.mjs"]] },
  "measure:worktree-scale": {
    priority: 2,
    steps: [["node", "scripts/measure-worktree-scale.mjs"]],
  },
  "measure:state-writes": {
    priority: 2,
    steps: [["node", "scripts/measure-state-writes.mjs"]],
  },
  "measure:backend-amplification": {
    priority: 2,
    steps: [["node", "scripts/measure-backend-amplification.mjs"]],
  },
  typecheck: { lane: "typecheck", priority: 1, steps: [["node", "scripts/typecheck.ts"]] },
  // Takes its own locks in run.mjs, for as long as the application runs.
  "visual:capture": { priority: 2, steps: [["node", "scripts/visual-capture/run.mjs"]] },
};

export function validationPriority(name, args) {
  if (
    (name === "test" || name === "test:integration") &&
    ((args[0] && !args[0].startsWith("-")) ||
      args.some((arg) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(arg)) ||
      args.some(
        (arg) =>
          arg === "-t" || arg === "--testNamePattern" || arg.startsWith("--testNamePattern="),
      ))
  )
    return name === "test" ? 0 : 1;
  return validationCommands[name]?.priority ?? 1;
}

// The lanes of tools that run through `validation:run --`.
const toolLanes = new Map([
  ["oxfmt", "light"],
  ["oxlint", "light"],
  ["knip", "light"],
  ["tsc", "tsc"],
]);
// Those that can run a whole suite or a build.
const heavyTools = new Set(["vitest", "playwright", "vite", "electron-vite", "pnpm", "npx"]);

// One worker keeps every focused run near 1 GB, so what counts is how long it holds its slot.
// Files that start the whole app take many times as long as other ones.
const maxFocusedCost = 20;
const slowTests = /(^|\/)tests\/(integration|full-app)\/|workflow\.test\.[cm]?[jt]sx?$/;
const focusedCost = (files) =>
  files.reduce((cost, file) => cost + (slowTests.test(file) ? 4 : 1), 0);
// Vitest options whose value is the next argument, so it is not taken for a file.
const valueOptions =
  /^(-t|--testNamePattern|-c|--config|--reporter|--outputFile|--project|--exclude|--maxWorkers|--pool|--environment|--testTimeout|--hookTimeout|--retry|--bail)$/;
// These run more than the named files, start more processes, or never finish.
const unfocusedOptions =
  /^(-w|--watch|--ui|--standalone|--changed|--related|--coverage|--typecheck|--browser|--inspect|--inspect-brk|--root|-r|--dir)([.=]|$)/;

/** The names in Vitest arguments that select test files, without a `:line` suffix. */
function testNames(args) {
  const names = [];
  for (let index = 0; index < args.length; index++) {
    if (valueOptions.test(args[index])) index++;
    else if (!args[index].startsWith("-")) names.push(args[index].replace(/:\d+$/, ""));
  }
  return names;
}

/** Whether these Vitest arguments name a few existing test files and nothing broader. */
function namesFewTestFiles(args) {
  const files = testNames(args);
  return (
    files.length > 0 &&
    focusedCost(files) <= maxFocusedCost &&
    !args.some((arg) => unfocusedOptions.test(arg)) &&
    // Vitest matches names by substring, so one that is not a file can select many.
    files.every((file) => /\.test\.[cm]?[jt]sx?$/.test(file) && existsSync(file))
  );
}

function vitestArguments(name, args) {
  if (name === "test" || name === "test:integration") return args;
  return name === "--" && args[0] === "vitest" && args[1] === "run" ? args.slice(2) : [];
}

// Where each command's tests are. The first match counts.
const testSuites = [
  ["tests/integration", "pnpm test:integration"],
  ["tests/electron", "pnpm test:electron:run"],
  ["tests/tooling", "pnpm validation:run -- node --test --test-concurrency=1"],
  ["tests/fixtures", undefined],
  ["tests", "pnpm test"],
];
/** The command that runs a test file, if one does. */
export const testCommand = (path) =>
  testSuites.find(([root]) => path === root || path.startsWith(`${root}/`))?.[1];

/**
 * Vitest silently leaves out a named path that its configuration does not include, as long as
 * another name matches. Says which paths those are and what runs them.
 */
export function misplacedTests(name, args) {
  const vitestArgs = vitestArguments(name, args);
  // Another configuration has its own files.
  if (vitestArgs.some((arg) => /^(-c|--config|--root|-r|--dir)([.=]|$)/.test(arg))) return;
  const command = name === "test:integration" ? "pnpm test:integration" : "pnpm test";
  const others = new Map();
  for (const file of testNames(vitestArgs)) {
    if (!existsSync(file)) continue;
    const path = relative("", file);
    const other = testCommand(path);
    if (!other || path === "tests" || other === command) continue;
    others.set(other, [...(others.get(other) ?? []), path]);
  }
  if (!others.size) return;
  return [
    `\`${command}\` does not include these paths, so nothing was run. Run them separately:`,
    ...[...others].map(([other, paths]) => `  ${other} ${paths.join(" ")}`),
  ].join("\n");
}

// A watcher never finishes, so it must not hold a slot of a small lane. No lane: starts at once.
export function validationLane(name, args, env = process.env) {
  if (validationCommands[name]?.split) return undefined;
  if (name === "visual:capture")
    // A full build compiles Swift, which can take minutes.
    return captureWork(args) === "build" && env.CAKE_BUILD_MODE === "full" ? "main" : undefined;
  if (namesFewTestFiles(vitestArguments(name, args))) return "focused";
  if (args.some((arg) => /^(-w|--watch)(=|$)/.test(arg))) return "main";
  // Also runs `tsc`.
  if (name === "typecheck" && args.includes("--compare")) return "tsc";
  const lists =
    // Choosing tests takes seconds; running them does not.
    (/^test:(affected|merge)$/.test(name) &&
      args.some((arg) => /^--(list|why|help)(=|$)/.test(arg))) ||
    // Loads every spec, which takes 1 GB, but starts no application.
    (name === "test:electron:run" && args.includes("--list"));
  if (lists) return "light";
  return (name === "--" ? toolLanes.get(args[0]) : validationCommands[name]?.lane) ?? "main";
}

/** Whether a command takes one of the few places for heavy jobs in the main lane. */
export function isHeavy(name, args) {
  if (validationLane(name, args) !== "main") return false;
  return name === "--" ? heavyTools.has(args[0]) : validationCommands[name]?.priority === 2;
}

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] === modulePath) {
  let [name, ...args] = process.argv.slice(2);
  if (args[0] === "--") args = args.slice(1);
  try {
    const misplaced = misplacedTests(name, args);
    if (misplaced) throw new Error(misplaced);
    if (name === "--") {
      const [command, ...childArgs] = args;
      if (!command) throw new Error("Usage: pnpm validation:run -- <command> [args...]");
      // The RStateTree plugin builds one TypeScript Program per worker.
      if (command === "oxlint" && !childArgs.some((arg) => /^--threads(=|$)/.test(arg)))
        childArgs.unshift("--threads=1");
      process.exitCode = await runValidationCommand(command, childArgs, {
        lane: validationLane(name, args),
        heavy: isHeavy(name, args),
        label: command,
      });
    } else {
      const entry = validationCommands[name];
      if (!entry) throw new Error(`Unknown validation script: ${name}`);
      const lane = validationLane(name, args);
      if (!lane || isValidationRun()) {
        // Inside the admission, so a command never waits for a slot while others wait for its build.
        if (entry.out)
          process.once("exit", await lockCheckout("out", { shared: entry.out === "reads" }));
        for (const [index, step] of entry.steps.entries()) {
          const [command, ...stepArgs] = step;
          const code = await runInherited(command, [
            ...stepArgs,
            ...(index === entry.steps.length - 1 ? args : []),
          ]);
          if (code !== 0) {
            process.exitCode ||= code;
            if (!entry.keepGoing) break;
          }
        }
      } else {
        process.exitCode = await runValidationCommand(
          process.execPath,
          [modulePath, name, ...args],
          {
            lane,
            heavy: isHeavy(name, args),
            priority: validationPriority(name, args),
            label: `pnpm ${name}`,
          },
        );
      }
    }
  } catch (error) {
    console.error(`[cake:validation] ${error.message}`);
    process.exitCode = 1;
  }
}
