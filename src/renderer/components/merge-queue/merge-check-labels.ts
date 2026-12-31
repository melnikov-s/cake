import type {
  CheckStep,
  CheckStepStatus,
  MergeCheckRun,
} from "../../../contracts/worktrees/merge-queue-history";

export const resultLabels = {
  passed: "Passed",
  exit: "Failed",
  crash: "Crashed",
  timeout: "Ran out of time",
  sleep: "Failed, and the Mac slept",
  start: "Could not start",
  stopped: "Stopped",
} satisfies Record<NonNullable<MergeCheckRun["result"]>, string>;
const stepLabels = {
  waiting: "Waiting",
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  stopped: "Stopped",
  "not-run": "Not run",
  kept: "Kept",
} satisfies Record<CheckStepStatus, string>;

/** Fits a row. The heading of the problem and the log say more. */
export function stepLabel({ status, last, run }: CheckStep) {
  const result = last ? run?.result : undefined;
  if (result === "exit" && run?.retry) return "Failed again";
  if (result === "sleep") return "Failed";
  return result ? resultLabels[result] : stepLabels[status];
}
