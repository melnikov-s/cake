import type { SubmitProblem } from "../stores/SubmitProblem";

/** Says why the composer cannot send. */
export function SubmitProblemNotice({ problem }: { problem: SubmitProblem }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 px-2 pb-2 text-xs text-muted-foreground"
      role="status"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{problem.message}</span>
    </div>
  );
}
