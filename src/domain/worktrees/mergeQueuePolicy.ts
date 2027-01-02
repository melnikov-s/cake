import type {
  MergeBatchStart,
  ProjectRecord,
  ProjectSettings,
} from "../../contracts/application/application-data";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import type { MergeStarter, WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";

/** Why the project's settings do not land the work of this session. */
export const notDelegatedReason =
  "Manual landing only: no chat or other session delegated this work";

/** The command that checks a project's finished work together, if its merge queue is on. */
export const mergeCheckOf = (project: ProjectRecord | undefined) =>
  project?.settings?.worktreeLanding !== "pull-request" &&
  project?.settings?.mergeQueueEnabled &&
  project.settings.mergeCheckCommand.trim()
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

/** Whether the project has a merge queue. Auto-merge says what joins it by itself. */
export const hasMergeQueue = (project: ProjectRecord | undefined) => joinsMergeQueue(project, {});

/**
 * Why these settings cannot replace the saved ones. In a managed project the check command is what
 * the user requires of every merge, so an agent, including the merge manager, cannot replace it.
 */
export const managedSettingsProblem = (
  project: ProjectRecord | undefined,
  next: Pick<ProjectSettings, "mergeCheckCommand" | "mergeQueueEnabled" | "worktreeLanding">,
  changedBy: "user" | "agent",
) => {
  if (project?.mergeManagerSessionId === undefined) return undefined;
  const saved = project.settings?.mergeCheckCommand ?? "";
  const enabled = project.settings?.mergeQueueEnabled ?? true;
  if (changedBy === "agent")
    return next.mergeCheckCommand === saved && next.mergeQueueEnabled === enabled
      ? undefined
      : "Nothing was saved. While this project has a merge manager, only the user can change mergeCheckCommand and mergeQueueEnabled: Project settings, Merge queue. You can still change other settings; leave these out.";
  if (next.worktreeLanding !== "pull-request" && enabled && !next.mergeQueueEnabled)
    return "This project has a merge manager, which needs the merge queue. Only the user can remove the merge manager: Project settings, Merge queue. After that the queue can be switched off.";
  return next.worktreeLanding !== "pull-request" && saved.trim() && !next.mergeCheckCommand.trim()
    ? "This project has a merge manager, which needs the check command. Only the user can remove the merge manager: Project settings, Merge queue. After that the check command can be cleared."
    : undefined;
};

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

export const batchStartOf = (project: ProjectRecord | undefined): MergeBatchStart =>
  project?.settings?.mergeBatchStart ?? "automatic";

/**
 * Why no session of this project can use the fast track, whoever chose it. All of these are the
 * user's decisions, so they are asked again whenever something is about to merge.
 */
export const fastTrackProblem = (project: ProjectRecord | undefined) => {
  if (!project) return "The project is not registered.";
  if (project.settings?.worktreeLanding === "pull-request")
    return "This project merges outside Cake.";
  if (project.mergeManagerSessionId !== undefined)
    return `The user chose session ${project.mergeManagerSessionId} as merge manager, which decides what merges.`;
  if (!project.autoMergeEnabled) return "The project's Auto-merge setting is off.";
  if (hasMergeQueue(project) && batchStartOf(project) === "manual")
    return "Nothing merges by itself in this project while batches start manually (mergeBatchStart is manual), also not on the fast track. The work waits in the merge queue until somebody starts a batch with it or merges it now.";
  return undefined;
};

/** Who decides about a project's work now. */
export interface BatchRules {
  readonly managerSessionId: string | undefined;
  readonly batchStart: MergeBatchStart;
}
/**
 * With Auto-merge off, only what the user added starts a batch. Other work can still be in the queue,
 * because it joined before. It keeps its place until somebody starts it.
 */
export const batchRulesOf = (
  project: ProjectRecord | undefined,
  request?: Pick<AutoMergeRequest, "addedByUser">,
): BatchRules => ({
  managerSessionId: project?.mergeManagerSessionId,
  batchStart: project?.autoMergeEnabled || request?.addedByUser ? batchStartOf(project) : "manual",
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

/** Whether it may start one. Only the timer needs a project whose batches start by themselves. */
export const mayStartWith = (starter: MergeStarter | undefined, rules: BatchRules) =>
  mayGoOnWith(starter, rules) && (starter?.by !== "timer" || rules.batchStart === "automatic");
