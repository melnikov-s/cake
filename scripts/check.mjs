/* global process, console */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { runInherited, runValidationCommand } from "./validation-queue.mjs";
import { testCommand } from "./validation-run.mjs";

const usage = `pnpm check [test files]
Checks this branch before it is finished: formats and lints the changed files, checks the types if
TypeScript changed, and runs the tests that changed and those named here.`;

const isTest = (file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file);
const isCode = (file) => /\.([cm]?[jt]sx?|swift)$/.test(file) && !isTest(file);
// The lockfile, because an updated package can have other types.
const changesTypes = (file) =>
  /\.[cm]?tsx?$/.test(file) || ["tsconfig.json", "pnpm-lock.yaml"].includes(file);

function gitPaths(...args) {
  const git = spawnSync("git", [...args, "-z"], { encoding: "utf8" });
  if (git.status !== 0) throw new Error(git.stderr || String(git.error));
  return git.stdout.split("\0").filter(Boolean);
}

/** The named test files, relative to the checkout. */
function namedTests(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    process.exit();
  }
  return args.map((arg) => {
    const file = relative("", arg);
    if (!isTest(file) || !existsSync(file))
      throw new Error(`${arg} is not an existing test file.\n${usage}`);
    return file;
  });
}

async function check(args) {
  const named = namedTests(args);
  // Everything since the branch left main: committed, uncommitted and not yet added.
  const changed = [
    ...gitPaths("diff", "--name-only", "--no-renames", "--merge-base", "main"),
    ...gitPaths("ls-files", "--others", "--exclude-standard"),
  ];
  const present = changed.filter((file) => existsSync(file));
  const suites = Map.groupBy(new Set([...present.filter(isTest), ...named]), testCommand);

  const started = performance.now();
  const lines = [];
  const failed = [];
  const run = async (name, step) => {
    const code = await step();
    // Ctrl-C, or whoever started this stops it.
    if (code === 130 || code === 143) process.exit(code);
    lines.push(`${code ? "failed " : "passed "} ${name}`);
    if (code) failed.push(name);
  };

  // First, because it changes files.
  await run(`format and lint (${present.length} changed files)`, () =>
    runValidationCommand(
      process.execPath,
      [join(import.meta.dirname, "check-files.mjs"), ...present],
      { lane: "light", priority: 0, label: "format and lint" },
    ),
  );
  if (changed.some(changesTypes))
    await run("types", () => runInherited("pnpm", ["--silent", "typecheck"]));
  else lines.push("skipped types: no TypeScript changed");

  const skipped = [];
  let tests = 0;
  for (const [command, files] of suites) {
    if (!command || command === "pnpm test:electron:run") {
      skipped.push(
        ...files.map((file) =>
          command
            ? `not run ${file}: Electron specs run in the merge queue`
            : `not run ${file}: no test command includes it`,
        ),
      );
      continue;
    }
    const [program, ...rest] = command.split(" ");
    tests += files.length;
    await run(`${command} (${files.length} ${files.length === 1 ? "file" : "files"})`, () =>
      runInherited(program, ["--silent", ...rest, ...files]),
    );
  }

  const seconds = Math.round((performance.now() - started) / 1000);
  const untested = tests === 0 && changed.some(isCode);
  const result = failed.length
    ? `Failed: ${failed.join(", ")}`
    : untested
      ? "Not tested"
      : "Passed";
  console.log(
    [
      `\n[cake:check] ${result}, after ${seconds} s`,
      ...[...lines, ...skipped].map((line) => `  ${line}`),
      ...(untested
        ? ["  Code changed, but no test ran. Name the tests that cover it: pnpm check <test files>"]
        : []),
      "  The merge queue checks the rest of the repository.",
    ].join("\n"),
  );
  return failed.length ? 1 : 0;
}

try {
  process.exitCode = await check(process.argv.slice(2));
} catch (error) {
  console.error(`[cake:check] ${error.message}`);
  process.exitCode = 1;
}
