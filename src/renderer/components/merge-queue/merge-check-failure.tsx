import type { FailedTests } from "../../../contracts/worktrees/merge-queue-history";

const SHOWN = 8;

/** The tests that a check's output named as failed. */
export function MergeCheckFailure({ tests }: { tests: FailedTests }) {
  const more = tests.names.length - SHOWN;
  return (
    <ul aria-label="Failed tests" className="grid gap-0.5 font-mono wrap-anywhere">
      {tests.names.slice(0, SHOWN).map((name) => (
        <li key={name}>{name}</li>
      ))}
      {(more > 0 || tests.partial) && (
        <li className="font-sans text-muted-foreground">
          {tests.partial ? "And more" : `And ${more} more`}
        </li>
      )}
    </ul>
  );
}
