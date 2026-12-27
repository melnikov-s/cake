/* global process, console */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isValidationRun, runInherited, runValidationCommand } from "./validation-queue.mjs";

// One source of truth for maintained validation commands. Steps are sequential;
// nested pnpm scripts inherit the same admission. Extra CLI args go to the final
// step, matching the old shell-script semantics without quoting/interpolation.
export const validationCommands = {
  build: { priority: 2, steps: [["node", "scripts/build.mjs", "full"]] },
  "build:slim": { priority: 2, steps: [["node", "scripts/build.mjs", "slim"]] },
  "dist:mac": {
    priority: 2,
    steps: [
      ["pnpm", "build"],
      ["pnpm", "package:mac"],
    ],
  },
  "package:mac": { priority: 2, steps: [["node", "scripts/package-mac.mjs"]] },
  "build:dictation": { priority: 2, steps: [["node", "scripts/build-dictation.mjs"]] },
  "build:speech": { priority: 2, steps: [["node", "scripts/build-speech.mjs"]] },
  "build:server": {
    priority: 2,
    steps: [
      ["node", "scripts/build-server.mjs"],
      ["vite", "build", "--config", "vite.browser.config.ts"],
    ],
  },
  "build:browser": {
    priority: 2,
    steps: [["vite", "build", "--config", "vite.browser.config.ts"]],
  },
  format: { lane: "quick", priority: 0, steps: [["oxfmt", "."]] },
  "format:check": { lane: "quick", priority: 0, steps: [["oxfmt", "--check", "."]] },
  lint: {
    lane: "quick",
    priority: 1,
    steps: [
      ["pnpm", "lint:oxlint"],
      ["pnpm", "lint:electron-specs"],
      ["pnpm", "lint:knip"],
    ],
  },
  // Fails when an Electron spec cannot be loaded. The list goes to stdout, errors to stderr.
  "lint:electron-specs": {
    lane: "quick",
    priority: 1,
    steps: [["sh", "-c", "playwright test --list > /dev/null"]],
  },
  "lint:knip": { lane: "quick", priority: 1, steps: [["knip"]] },
  "lint:oxlint": {
    lane: "quick",
    priority: 0,
    steps: [
      [
        "oxlint",
        "src",
        "tests/fixtures/scripted-integration.ts",
        "tests/fixtures/queued-integration.ts",
        "tests/fixtures/rich-integration.ts",
      ],
    ],
  },
  "lint:anti-slop:audit": { lane: "quick", priority: 1, steps: [["oxlint", "."]] },
  "theme:build": {
    priority: 1,
    steps: [
      ["node", "scripts/generate-vscode-theme.mjs"],
      ["oxfmt", "src/assets/vscode-companion/themes"],
    ],
  },
  test: { priority: 2, steps: [["vitest", "run"]] },
  "test:affected": { priority: 2, steps: [["node", "scripts/affected-tests.ts"]] },
  "test:integration": {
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
        "tests/tooling/effect-tooling.test.mjs",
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
    priority: 2,
    steps: [
      ["pnpm", "build:slim"],
      ["node", "scripts/build-server.mjs"],
      // With one worker the whole suite outlasts the default 30-minute Electron run deadline.
      ["env", "CAKE_ELECTRON_RUN_TIMEOUT_MINUTES=180", "playwright", "test"],
    ],
  },
  "test:electron:full": {
    priority: 2,
    steps: [
      ["pnpm", "build"],
      ["node", "scripts/build-server.mjs"],
      // With one worker the whole suite outlasts the default 30-minute Electron run deadline.
      ["env", "CAKE_ELECTRON_RUN_TIMEOUT_MINUTES=180", "playwright", "test"],
    ],
  },
  "test:electron:run": { priority: 2, steps: [["playwright", "test"]] },
  "test:packaged": {
    priority: 2,
    steps: [["playwright", "test", "tests/electron/packaged-app.smoke.spec.ts"]],
  },
  "perf:collect": {
    priority: 2,
    steps: [["node", "scripts/performance/user-performance.ts", "collect"]],
  },
  "perf:check": {
    priority: 2,
    steps: [["node", "scripts/performance/user-performance.ts", "check"]],
  },
  "measure:session-churn": {
    priority: 2,
    steps: [["node", "scripts/measure-session-churn.ts"]],
  },
  "measure:session-switch": {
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
  "measure:backend-amplification": {
    priority: 2,
    steps: [["node", "scripts/measure-backend-amplification.mjs"]],
  },
  // Beside other jobs, one checker finishes sooner than the default four, which repeat
  // each other's work on shared types and take cores from running tests.
  typecheck: { lane: "quick", priority: 1, steps: [["tsc", "--noEmit", "--checkers", "1"]] },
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

// Tools that get the quick lane when run through `validation:run --`.
const quickTools = new Set(["oxfmt", "oxlint", "knip", "tsc"]);

const maxFocusedFiles = 5;
// Vitest options whose value is the next argument, so it is not taken for a file.
const valueOptions =
  /^(-t|--testNamePattern|-c|--config|--reporter|--outputFile|--project|--exclude|--maxWorkers|--pool|--environment|--testTimeout|--hookTimeout|--retry|--bail)$/;
// These run more than the named files, start more processes, or never finish.
const unfocusedOptions =
  /^(-w|--watch|--ui|--standalone|--changed|--related|--coverage|--typecheck|--browser|--inspect|--inspect-brk|--root|-r|--dir)([.=]|$)/;

/** Whether these Vitest arguments name a few existing test files and nothing broader. */
function namesFewTestFiles(args) {
  let files = 0;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (unfocusedOptions.test(arg)) return false;
    if (valueOptions.test(arg)) index++;
    else if (!arg.startsWith("-")) {
      const file = arg.replace(/:\d+$/, "");
      // Vitest matches names by substring, so one that is not a file can select many.
      if (!/\.test\.[cm]?[jt]sx?$/.test(file) || !existsSync(file)) return false;
      files++;
    }
  }
  return files > 0 && files <= maxFocusedFiles;
}

// A watcher never finishes, so it must not hold the quick lane's only slot.
export function validationLane(name, args) {
  const vitestArgs =
    name === "test" || name === "test:integration"
      ? args
      : name === "--" && args[0] === "vitest" && args[1] === "run"
        ? args.slice(2)
        : [];
  if (namesFewTestFiles(vitestArgs)) return "focused";
  const quick =
    name === "--"
      ? quickTools.has(args[0])
      : validationCommands[name]?.lane === "quick" ||
        // Choosing tests takes seconds; running them does not.
        (name === "test:affected" && args.some((arg) => /^--(list|why|help)(=|$)/.test(arg)));
  return quick && !args.some((arg) => /^(-w|--watch)(=|$)/.test(arg)) ? "quick" : "main";
}

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] === modulePath) {
  let [name, ...args] = process.argv.slice(2);
  if (args[0] === "--") args = args.slice(1);
  try {
    if (name === "--") {
      const [command, ...childArgs] = args;
      if (!command) throw new Error("Usage: pnpm validation:run -- <command> [args...]");
      process.exitCode = await runValidationCommand(command, childArgs, {
        lane: validationLane(name, args),
        label: command,
      });
    } else {
      const entry = validationCommands[name];
      if (!entry) throw new Error(`Unknown validation script: ${name}`);
      if (isValidationRun()) {
        for (const [index, step] of entry.steps.entries()) {
          const [command, ...stepArgs] = step;
          const code = await runInherited(command, [
            ...stepArgs,
            ...(index === entry.steps.length - 1 ? args : []),
          ]);
          if (code !== 0) {
            process.exitCode = code;
            break;
          }
        }
      } else {
        process.exitCode = await runValidationCommand(
          process.execPath,
          [modulePath, name, ...args],
          {
            lane: validationLane(name, args),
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
