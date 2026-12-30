import type {
  AutoMergeRequest,
  MergeQueue,
  ProjectAutoMerge,
} from "../../contracts/worktrees/auto-merge";
import type {
  SessionLandingHold,
  SessionMergeWait,
} from "../../contracts/worktrees/worktree-operation-data";
import type { SessionFastTrack } from "../../contracts/worktrees/fast-track";
import type { MergeQueueWork } from "../../contracts/worktrees/merge-queue-work";
import { Model, child, observable } from "r-state-tree";
import { WorktreeOperation } from "./WorktreeOperation";

/** Window projection of process-lifetime Managed Worktree operation progress. */
export class WorktreeOperationCatalog extends Model {
  readonly autoMergeProjects: ProjectAutoMerge[] = observable([]);
  readonly autoMergeRequests: AutoMergeRequest[] = observable([]);
  readonly landingHolds: SessionLandingHold[] = observable([]);
  readonly fastTracks: SessionFastTrack[] = observable([]);
  readonly mergeWaits: SessionMergeWait[] = observable([]);
  readonly mergeQueues: MergeQueue[] = observable([]);
  readonly mergeQueueWork: MergeQueueWork[] = observable([]);

  @child(WorktreeOperation) operations: WorktreeOperation[] = observable([]);

  find(workspacePath: string) {
    return this.operations.find((operation) => operation.workspacePath === workspacePath);
  }
}
