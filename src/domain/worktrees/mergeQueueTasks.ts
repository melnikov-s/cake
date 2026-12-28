import { basename } from "node:path";
import type { FailedTests } from "../../contracts/worktrees/merge-queue-history";

/** Short lines about what a session does for the queue. They only repeat what the queue found. */

export interface CheckFailure {
  readonly command?: string | undefined;
  readonly failedTests?: FailedTests | undefined;
}

const cut = (text: string, length = 80) =>
  text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;

const testCount = ({ names, partial }: FailedTests) =>
  partial ? "failing tests" : `${names.length} failing ${names.length === 1 ? "test" : "tests"}`;

export const conflictTask = (files: ReadonlyArray<string>) => {
  const [first] = files;
  if (!first) return "Fixing a conflict";
  const more = files.length - 1;
  return `Fixing a conflict in ${basename(first)}${more ? ` and ${more} more ${more === 1 ? "file" : "files"}` : ""}`;
};
/** What somebody wrote when they sent the work back. */
export const noteTask = (note: string) => cut(note.trim().split("\n", 1)[0] ?? "");
export const mergeCommitTask = "Moving changes out of a merge commit";
export const failureTask = ({ command, failedTests }: CheckFailure) => {
  if (!failedTests) return `Fixing a failed check${command ? `: ${cut(command)}` : ""}`;
  const only =
    failedTests.partial || failedTests.names.length > 1 ? undefined : failedTests.names[0];
  // The directories of a test file say less than its name.
  return `Fixing ${testCount(failedTests)}${only ? `: ${cut(only.replace(/^\S*\//, ""))}` : ""}`;
};
/** `otherwise` says what is known if the output names no test and the command has no steps. */
export const repairTask = (what: string, failure: CheckFailure, otherwise: string) =>
  `Repairing ${what}: ${
    failure.failedTests
      ? testCount(failure.failedTests)
      : failure.command
        ? `${cut(failure.command)} fails`
        : otherwise
  }`;
