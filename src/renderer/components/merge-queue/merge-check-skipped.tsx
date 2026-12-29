import type { SkippedStep } from "../../../contracts/worktrees/merge-queue-history";
import { MergeCheckFailure } from "./merge-check-failure";

/** The steps of the check that a merge does not wait for: what failed, and what has no result. */
export function MergeCheckSkipped({ steps }: { steps: ReadonlyArray<SkippedStep> }) {
  const unfinished = steps.filter((step) => step.status === "unfinished");
  return (
    <ul aria-label="Skipped steps" className="grid gap-2 text-xs">
      {steps.map(
        ({ projectPath, command, status, failedTests }) =>
          status === "failed" && (
            <li key={`${projectPath} ${command}`} className="grid min-w-0 gap-1">
              <span className="wrap-anywhere">
                <span className="font-medium text-destructive">Failed: </span>
                <code className="font-mono">{command}</code>
              </span>
              {failedTests && <MergeCheckFailure tests={failedTests} />}
            </li>
          ),
      )}
      {unfinished.length > 0 && (
        <li className="leading-relaxed wrap-anywhere">
          <span className="font-medium">Not finished: </span>
          {unfinished.map(({ projectPath, command }, index) => (
            <span key={`${projectPath} ${command}`}>
              {index > 0 && ", "}
              <code className="font-mono">{command}</code>
            </span>
          ))}
        </li>
      )}
    </ul>
  );
}
