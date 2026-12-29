import type {
  AutoMergeRequest,
  MergeQueue,
  ProjectAutoMerge,
} from "../../contracts/worktrees/auto-merge";
import type {
  SessionLandingHold,
  SessionMergeWait,
} from "../../contracts/worktrees/worktree-operation-data";
import type { MergeQueueWork } from "../../contracts/worktrees/merge-queue-work";
import { Model, child, observable } from "r-state-tree";
import { WorktreeOperation } from "./WorktreeOperation";

/** Window projection of process-lifetime Managed Worktree operation progress. */
export class WorktreeOperationCatalog extends Model {
  autoMergeProjects: ProjectAutoMerge[] = observable([]);
  autoMergeRequests: AutoMergeRequest[] = observable([]);
  landingHolds: SessionLandingHold[] = observable([]);
  mergeWaits: SessionMergeWait[] = observable([]);
  mergeQueues: MergeQueue[] = observable([]);
  mergeQueueWork: MergeQueueWork[] = observable([]);

  @child(WorktreeOperation) operations: WorktreeOperation[] = observable([]);

  find(workspacePath: string) {
    return this.operations.find((operation) => operation.workspacePath === workspacePath);
  }
}
