import type { ProjectRecord } from "../../contracts/application/application-data";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import type { BatchStarter } from "../../services/worktrees/WorktreeLandingCoordinator";

/** The command that checks a project's finished work together, if it has one. */
export const mergeCheckOf = (project: ProjectRecord | undefined) =>
  project?.settings?.worktreeLanding !== "pull-request" &&
  project?.settings?.mergeCheckCommand.trim()
    ? {
        script: project.settings.mergeCheckCommand,
        timeoutSeconds: project.settings.mergeCheckTimeoutSeconds,
      }
    : undefined;

/** A child worktree merges into its parent's branch, which the queue does not check. */
export const joinsMergeQueue = (
  project: ProjectRecord | undefined,
  record: Pick<WorktreeRecord, "parentWorktreePath">,
) => mergeCheckOf(project) !== undefined && !record.parentWorktreePath;

/**
 * Whether a batch that this starter chose may merge a project's work. The timer leaves a managed
 * project alone, and a manager's batch ends when somebody else decides. The user may always.
 */
export const mayStartWith = (starter: BatchStarter, managerSessionId: string | undefined) =>
  starter.by === "user" ||
  (starter.by === "manager" ? starter.managerSessionId : undefined) === managerSessionId;
