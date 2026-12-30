import { Model, observable } from "r-state-tree";
import type { MergeCheckOutput } from "../../contracts/worktrees/merge-queue-history";

/** The output of one step of a check, only while the user reads it. */
export class MergeCheckLog extends Model {
  checkId: string | undefined;
  step = 0;
  /** What is loaded so far, without gaps and up to the newest line. */
  readonly parts: MergeCheckOutput[] = observable([]);
  observationError: string | undefined;
}
