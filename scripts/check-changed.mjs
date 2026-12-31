/* global process, console */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { runInherited } from "./validation-queue.mjs";
import { oxlintPaths } from "./validation-run.mjs";

function gitPaths(...args) {
  const git = spawnSync("git", [...args, "-z"], { encoding: "utf8" });
  if (git.status !== 0) throw new Error(git.stderr || String(git.error));
  return git.stdout.split("\0").filter(Boolean);
}

// Everything since the branch left main: committed, uncommitted and not yet added.
const changed = [
  ...gitPaths("diff", "--name-only", "--diff-filter=d", "--merge-base", "main"),
  ...gitPaths("ls-files", "--others", "--exclude-standard"),
];
const linted = changed.filter((file) =>
  oxlintPaths.some((path) => file === path || file.startsWith(`${path}/`)),
);

// Without paths, both tools would take the whole repository.
const steps = [
  changed.length > 0 && ["oxfmt", "--no-error-on-unmatched-pattern", ...changed],
  // All tests: that takes seconds, and is what the merge check runs.
  ["node", join(import.meta.dirname, "test-time.mjs")],
  // The RStateTree plugin builds one TypeScript Program per worker.
  linted.length > 0 && ["oxlint", "--threads=1", "--no-error-on-unmatched-pattern", ...linted],
];
for (const step of steps) {
  if (!step) continue;
  const [command, ...args] = step;
  // A later step also reports its errors when an earlier one fails.
  process.exitCode = (await runInherited(command, args)) || process.exitCode;
}
console.log(
  `${process.exitCode ? "Failed" : "Passed"}: ${changed.length} changed files formatted, ${linted.length} linted with Oxlint, all tests checked for real waits`,
);
