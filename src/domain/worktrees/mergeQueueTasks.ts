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
/** `otherwise` says what is known if the output names no test and the command has no steps. */
export const failureLabel = (failures: ReadonlyArray<CheckFailure>, otherwise: string) =>
  failures
    .flatMap(({ failedTests, command }) =>
      failedTests ? [testCount(failedTests)] : command ? [`${cut(command)} fails`] : [],
    )
    .join(", ") || otherwise;
export const repairTask = (
  what: string,
  failures: ReadonlyArray<CheckFailure>,
  otherwise: string,
) => `Repairing ${what}: ${failureLabel(failures, otherwise)}`;
