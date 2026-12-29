import { Effect, Option, SubscriptionRef } from "effect";
import {
  defaultProjectSettings,
  type ProjectSettings,
} from "../../contracts/application/application-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { agentsOf } from "../../contracts/worktrees/merge-queue-history";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import { needsManagedReview } from "./mergeQueuePolicy";
import type { WorktreeLifecycle } from "../../services/worktrees/ManagedWorktrees";

/** The Project's configured worktree commands. Blank commands select the built-in Git ones. */
export const lifecycleFromSettings = (settings: ProjectSettings): WorktreeLifecycle => {
  const lifecycle: { -readonly [Key in keyof WorktreeLifecycle]: WorktreeLifecycle[Key] } = {};
  if (settings.worktreeCreateCommand.trim())
    lifecycle.createCommand = settings.worktreeCreateCommand;
  if (settings.worktreeSetupCommands.trim())
    lifecycle.setupCommand = settings.worktreeSetupCommands;
  if (settings.worktreeRemoveCommand.trim())
    lifecycle.removeCommand = settings.worktreeRemoveCommand;
  if (settings.worktreeCommandTimeoutSeconds > 0)
    lifecycle.timeout = `${settings.worktreeCommandTimeoutSeconds} seconds`;
  return lifecycle;
};

const projectSettings = Effect.fn("WorktreeLifecycle.projectSettings")(function* (
  projectPath: string,
) {
  const application = yield* ApplicationState;
  return (
    application.snapshot().projects.find((project) => project.path === projectPath)?.settings ??
    defaultProjectSettings()
  );
});

/** Direct landing permission is independent of worktree ownership and global auto-merge. */
export const requireDirectMerge = Effect.fn("WorktreeLifecycle.requireDirectMerge")(function* (
  projectPath: string,
) {
  if ((yield* projectSettings(projectPath)).worktreeLanding === "pull-request")
    return yield* new WorktreeLandingError({
      operation: "merge",
      message:
        "This project merges outside Cake. Commit on the worktree branch and follow the repository’s pull request workflow; Cake does not merge its worktrees.",
    });
});

/**
 * A merge manager's decision cannot be replaced by a merge that only an agent asked for. The agent
 * that repairs a batch has the permission of that batch only, so its worktree does not merge either.
 */
export const requireReviewedMerge = Effect.fn("WorktreeLifecycle.requireReviewedMerge")(function* (
  record: Pick<WorktreeRecord, "projectPath" | "parentWorktreePath" | "worktreePath">,
) {
  const queue = yield* Effect.serviceOption(MergeQueueStorage);
  if (
    Option.isSome(queue) &&
    (yield* SubscriptionRef.get(queue.value.state)).batches.some((batch) =>
      agentsOf(batch).some((agent) => agent.worktreePath === record.worktreePath),
    )
  )
    return yield* new WorktreeLandingError({
      operation: "merge",
      message:
        "Cake started the session of this worktree to repair a merge batch. Its fix merges only with that batch: pass it to worktrees.startMergeBatch as repair. Only the user can merge the worktree itself, with Merge in the session.",
    });
  const project = (yield* ApplicationState)
    .snapshot()
    .projects.find((item) => item.path === record.projectPath);
  if (needsManagedReview(project, record))
    return yield* new WorktreeLandingError({
      operation: "merge",
      message: `This project's merge manager, session ${project?.mergeManagerSessionId}, decides what merges, so agents cannot merge directly. Declare finished work with worktrees.reportReadiness; the merge manager reviews it and starts it through the merge queue. Only the user can merge without that, with Merge in the session or by starting a batch in the merge queue.`,
    });
});

/** Lifecycle commands and landing policy for the Project that owns a Managed Worktree. */
export const forProject = Effect.fn("WorktreeLifecycle.forProject")(function* (
  projectPath: string,
) {
  const settings = yield* projectSettings(projectPath);
  return {
    lifecycle: lifecycleFromSettings(settings),
    landsThroughPullRequests: settings.worktreeLanding === "pull-request",
  };
});
