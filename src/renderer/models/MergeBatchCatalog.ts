import { Model, observable } from "r-state-tree";
import type { UncheckedMerge } from "../../contracts/worktrees/fast-track";
import type { MergeBatchRecord } from "../../contracts/worktrees/merge-queue-history";

/** The latest batches of the repository whose merge queue is open, newest first. */
export class MergeBatchCatalog extends Model {
  projectPath: string | undefined;
  readonly batches: MergeBatchRecord[] = observable([]);
  /** What merged there without the queue, newest first. */
  readonly outside: UncheckedMerge[] = observable([]);
}
