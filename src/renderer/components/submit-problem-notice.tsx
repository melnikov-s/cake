import { Button } from "@/components/ui/button";
import type { SubmitProblem } from "../stores/SubmitProblem";

/** Says why the composer cannot send, and offers the way to continue when there is one. */
export function SubmitProblemNotice({ problem }: { problem: SubmitProblem }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 px-2 pb-2 text-xs text-muted-foreground"
      role="status"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{problem.message}</span>
      {problem.resolve && (
        <Button type="button" variant="outline" size="sm" onClick={problem.resolve}>
          Continue
        </Button>
      )}
    </div>
  );
}
