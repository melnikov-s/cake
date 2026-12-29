import {
  mergeBatchSizesConflict,
  type ProjectRecord,
  type ProjectSettings,
} from "../../contracts/application/application-data";
import type { MergeBatchStart } from "../../contracts/worktrees/auto-merge";
import type { MergeStarter, WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";

/** The command that checks a project's finished work together, if it has one. */
export const mergeCheckOf = (project: ProjectRecord | undefined) =>
  project?.settings?.worktreeLanding !== "pull-request" &&
  project?.settings?.mergeCheckCommand.trim()
    ? {
        script: project.settings.mergeCheckCommand,
        timeoutSeconds: project.settings.mergeCheckTimeoutSeconds,
      }
    : undefined;

/**
 * Whether only the merge manager or the user may merge this worktree. A child worktree merges into
 * its parent's branch, and the parent is what the manager reviews.
 */
export const needsManagedReview = (
  project: ProjectRecord | undefined,
  record: Pick<WorktreeRecord, "parentWorktreePath">,
) =>
  project?.mergeManagerSessionId !== undefined &&
  project.settings?.worktreeLanding !== "pull-request" &&
  !record.parentWorktreePath;

/**
 * Whether finished work waits in the queue instead of merging on its own. In a project with a merge
 * manager it does so also without a check command, and nothing merges it until there is one. A child
 * worktree merges into its parent's branch, which the queue does not check.
 */
export const joinsMergeQueue = (
  project: ProjectRecord | undefined,
  record: Pick<WorktreeRecord, "parentWorktreePath">,
) =>
  needsManagedReview(project, record) ||
  (mergeCheckOf(project) !== undefined && !record.parentWorktreePath);

/** Whether the project's delegated work merges through the queue, whoever starts its batches. */
export const hasMergeQueue = (project: ProjectRecord | undefined) => joinsMergeQueue(project, {});

/**
 * Why these settings cannot replace the saved ones. In a managed project the check command is what
 * the user requires of every merge, so an agent, including the merge manager, cannot replace it.
 */
export const managedSettingsProblem = (
  project: ProjectRecord | undefined,
  next: Pick<ProjectSettings, "mergeCheckCommand" | "worktreeLanding">,
  changedBy: "user" | "agent",
) => {
  if (project?.mergeManagerSessionId === undefined) return undefined;
  const saved = project.settings?.mergeCheckCommand ?? "";
  if (changedBy === "agent")
    return next.mergeCheckCommand === saved
      ? undefined
      : "Nothing was saved. While this project has a merge manager, only the user can change mergeCheckCommand: Project settings, Merge queue, Check command. You can still change other settings; leave this one out.";
  return next.worktreeLanding !== "pull-request" && saved.trim() && !next.mergeCheckCommand.trim()
    ? "This project has a merge manager, which needs the check command. Only the user can remove the merge manager: Project settings, Merge queue. After that the check command can be cleared."
    : undefined;
};

/** Why these numbers cannot decide together when a batch starts. */
export const batchSizesProblem = ({
  mergeBatchTriggerSessions: trigger,
  mergeBatchMinimumSessions: minimum,
}: Pick<ProjectSettings, "mergeBatchTriggerSessions" | "mergeBatchMinimumSessions">) =>
  mergeBatchSizesConflict(trigger, minimum)
    ? `Nothing was saved. A batch cannot start right away at ${trigger} (mergeBatchTriggerSessions) while it waits for at least ${minimum} (mergeBatchMinimumSessions). Raise the first to ${minimum} or more, set it to 0 to turn it off, or lower the second.`
    : undefined;

/**
 * Why this project cannot be removed. Removal forgets the merge manager, so an agent that removes
 * a managed project and adds it again would end the review that the user requires.
 */
export const managedRemovalProblem = (
  project: ProjectRecord | undefined,
  requestedBy: "user" | "agent",
) =>
  project?.mergeManagerSessionId !== undefined && requestedBy === "agent"
    ? "Nothing was removed. While this project has a merge manager, only the user can remove it: right-click the project in the sidebar, Remove Project…. Ask the user to do that."
    : undefined;

/** Finished work joins the queue either way. This only decides who may start a batch with it. */
export const batchStartOf = (project: ProjectRecord | undefined): MergeBatchStart =>
  project?.autoMergeEnabled ? "automatic" : "manual";

/**
 * Why no session of this project may merge past its queue, whatever Project Chat chose. All of these
 * are the user's decisions, so they are asked again whenever something is about to merge.
 */
export const directMergeProblem = (project: ProjectRecord | undefined) => {
  if (!project) return "The project is not registered.";
  if (project.settings?.worktreeLanding === "pull-request")
    return "This project merges outside Cake.";
  if (project.mergeManagerSessionId !== undefined)
    return `The user chose session ${project.mergeManagerSessionId} as merge manager, which decides what merges.`;
  if (batchStartOf(project) === "manual")
    return hasMergeQueue(project)
      ? "Only the user starts merges in this project (mergeBatchStart is manual)."
      : "The project's Auto-merge setting is off.";
  return undefined;
};

/** Who decides about a project's work now. */
export interface BatchRules {
  readonly managerSessionId: string | undefined;
  readonly batchStart: MergeBatchStart;
}
export const batchRulesOf = (project: ProjectRecord | undefined): BatchRules => ({
  managerSessionId: project?.mergeManagerSessionId,
  batchStart: batchStartOf(project),
});

/**
 * Whether a batch that this starter chose may go on merging a project's work. The timer leaves a
 * managed project alone, and a manager's batch ends when somebody else decides. The user may
 * always. An interrupted merge of an older version does not name its starter, and that permits
 * nothing.
 */
export const mayGoOnWith = (starter: MergeStarter | undefined, { managerSessionId }: BatchRules) =>
  starter !== undefined &&
  (starter.by === "user" ||
    (starter.by === "manager" ? starter.managerSessionId : undefined) === managerSessionId);

/** Whether it may start one. Only the user starts batches of a project that waits for the user. */
export const mayStartWith = (starter: MergeStarter | undefined, rules: BatchRules) =>
  mayGoOnWith(starter, rules) && (starter?.by === "user" || rules.batchStart === "automatic");
