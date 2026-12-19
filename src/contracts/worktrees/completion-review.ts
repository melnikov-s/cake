/** These messages are also retained on existing to-dos. Keep failures and human requests inline. */
export const completionPrefix = "Task completed without automatic landing. ";
export const mergeReview = {
  missingReadiness:
    "No validated merge readiness was declared. If the task should land, complete fresh validation and declare readiness in a new turn.",
  pullRequest:
    "Review the completed work and follow the project’s pull request process; Cake cannot merge it.",
  expired:
    "Review the worktree. Auto-merge authorization expired at restart; fresh readiness is required for automatic landing.",
  indirect:
    "Review and merge manually if appropriate; this task was not directly delegated by Project Chat.",
  disabled: "Auto-merge is off. Review the changes and merge manually if appropriate.",
  changed: "Review the worktree. Auto-merge authorization changed; fresh readiness is required.",
  waiting:
    "Review the completed work; auto-merge is still waiting for the worktree to become available.",
};

const routineReasons = new Set([
  ...Object.values(mergeReview),
  completionPrefix + mergeReview.missingReadiness,
  ...[
    "this project merges outside Cake",
    "the project’s Auto-merge setting is off",
    "the task did not run in a managed worktree",
    "this task was not directly delegated by the owning Project Chat",
  ].map((block) => `${completionPrefix}Auto-merge unavailable: ${block}.`),
]);

export const isRoutineMergeReview = (reason: string) => routineReasons.has(reason);
