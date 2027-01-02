/* global process */
import { join } from "node:path";
import { runInherited } from "./validation-queue.mjs";
import { oxlintPaths } from "./validation-run.mjs";

// The part of `pnpm check` that takes one place in the light lane. Its arguments are the changed files.
const changed = process.argv.slice(2);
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
