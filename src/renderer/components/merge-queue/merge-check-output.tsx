import { useLayoutEffect, useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { MergeCheckRun } from "../../../contracts/worktrees/merge-queue-history";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { LoadingSpinner } from "../ui/loading-state";

/** The end of a check's output on demand. While the check runs, it follows new lines. */
export const MergeCheckOutput = observer(function MergeCheckOutput({
  check,
}: {
  check: MergeCheckRun;
}) {
  const store = useStore(RootStore).mergeQueueStore;
  const open = store.openCheckId === check.id;
  const { output } = store;
  const scroller = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    if (!open) following.current = true;
    else if (following.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [open, output?.text]);
  // Cake keeps no output of a check that passed.
  if (check.endedAt !== undefined && check.logPath === undefined) return null;
  return (
    <div className="grid min-w-0 gap-1.5">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2.5 justify-self-start"
        aria-expanded={open}
        onClick={() => store.toggleOutput(check.id)}
      >
        {`${open ? "Hide" : "Show"} ${check.endedAt === undefined ? "live output" : "log"}`}
      </Button>
      {open &&
        (output === undefined ? (
          <LoadingSpinner label="Loading output" />
        ) : output.observationError ? (
          <p role="alert" className="text-xs text-destructive">
            {output.observationError}
          </p>
        ) : (
          <>
            {output.truncated && (
              <p className="text-xs text-muted-foreground">Only the end is shown.</p>
            )}
            <pre
              ref={scroller}
              tabIndex={0}
              aria-label="Check output"
              className="max-h-80 overflow-auto rounded-md bg-muted/65 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
                following.current = scrollHeight - scrollTop - clientHeight < 24;
              }}
            >
              {output.text || "No output yet."}
            </pre>
          </>
        ))}
    </div>
  );
});
