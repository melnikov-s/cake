import { useState } from "react";
import type { FailedTests } from "../../../contracts/worktrees/merge-queue-history";
import { Button } from "../ui/button";

const SHOWN = 5;

/** The tests that a check's output named as failed. */
export function MergeCheckFailure({ tests }: { tests: FailedTests }) {
  const [all, setAll] = useState(false);
  const { names, partial } = tests;
  // One that is left out takes no more space than the button.
  const shown = all || names.length <= SHOWN + 1 ? names : names.slice(0, SHOWN);
  const more = names.length - shown.length;
  return (
    <ul aria-label="Failed tests" className="grid min-w-0 gap-0.5 font-mono wrap-anywhere">
      {shown.map((name) => (
        <li key={name}>{name}</li>
      ))}
      {more > 0 ? (
        <li className="font-sans">
          <Button
            variant="link"
            size="inline"
            className="phone:min-h-10"
            onClick={() => setAll(true)}
          >
            {`Show ${more} more`}
          </Button>
        </li>
      ) : (
        partial && <li className="font-sans text-muted-foreground">And more</li>
      )}
    </ul>
  );
}
