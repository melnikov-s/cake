/** These messages are also retained on existing to-dos. Keep failures and human requests inline. */
export const completionPrefix = "Task completed without automatic landing. ";
export const mergeReview = {
  missingReadiness:
    "No validated merge readiness was declared. If the task should land, complete fresh validation and declare readiness in a new turn.",
  pullRequest:
    "Review the completed work and follow the project’s pull request process; Cake cannot merge it.",
  expired:
    "Review the worktree. Auto-merge authorization expired at restart; fresh readiness is required for automatic landing.",
  notDelegated:
    "Review and merge manually if appropriate; no chat or other session delegated this task.",
  disabled: "Auto-merge is off. Review the changes and merge manually if appropriate.",
  disabledWithQueue:
    "Auto-merge is off. Review the changes, then add the session to the merge queue or merge it.",
  changed: "Review the worktree. Auto-merge authorization changed; fresh readiness is required.",
  waiting:
    "Review the completed work; auto-merge is still waiting for the worktree to become available.",
};

const routineReasons = new Set([
  ...Object.values(mergeReview),
  completionPrefix + mergeReview.missingReadiness,
  // Cake no longer writes this, but open to-dos can still have it.
  "Review and merge manually if appropriate; this task was not directly delegated by Project Chat.",
  ...[
    "this project merges outside Cake",
    "the project’s Auto-merge setting is off",
    "the task did not run in a managed worktree",
    "no chat or other session delegated this task",
    "this task was not directly delegated by the owning Project Chat",
  ].map((block) => `${completionPrefix}Auto-merge unavailable: ${block}.`),
]);

export const isRoutineMergeReview = (reason: string) => routineReasons.has(reason);
