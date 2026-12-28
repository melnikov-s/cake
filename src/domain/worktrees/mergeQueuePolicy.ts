import type { ProjectRecord, ProjectSettings } from "../../contracts/application/application-data";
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

/** Why these settings cannot replace the saved ones. */
export const managedSettingsProblem = (
  project: ProjectRecord | undefined,
  next: Pick<ProjectSettings, "mergeCheckCommand" | "worktreeLanding">,
) =>
  project?.mergeManagerSessionId !== undefined &&
  next.worktreeLanding !== "pull-request" &&
  project.settings?.mergeCheckCommand.trim() &&
  !next.mergeCheckCommand.trim()
    ? "This project has a merge manager, which needs the check command. Only the user can remove the merge manager: Project settings, Merge queue. After that the check command can be cleared."
    : undefined;

/**
 * Whether a batch that this starter chose may merge a project's work. The timer leaves a managed
 * project alone, and a manager's batch ends when somebody else decides. The user may always. An
 * interrupted merge of an older version does not name its starter, and that permits nothing.
 */
export const mayStartWith = (
  starter: MergeStarter | undefined,
  managerSessionId: string | undefined,
) =>
  starter !== undefined &&
  (starter.by === "user" ||
    (starter.by === "manager" ? starter.managerSessionId : undefined) === managerSessionId);
