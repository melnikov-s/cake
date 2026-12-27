import type { ProjectRecord } from "../../contracts/application/application-data";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";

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
