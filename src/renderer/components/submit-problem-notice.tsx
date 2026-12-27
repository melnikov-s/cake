import { observer } from "r-state-tree/react";
import type { ChatStore } from "../stores/ChatStore";

/** Says why the composer cannot send. Depends on the draft, so it renders apart from Chat. */
export const SubmitProblemNotice = observer(function SubmitProblemNotice({
  store,
}: {
  store: ChatStore;
}) {
  const problem = store.submitProblem;
  if (!problem) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 px-2 pb-2 text-xs text-muted-foreground"
      role="status"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{problem.message}</span>
    </div>
  );
});
