import { Model } from "r-state-tree";

/** The end of one check's output, only while the user reads it. */
export class MergeCheckLog extends Model {
  checkId: string | undefined;
  text = "";
  truncated = false;
  observationError: string | undefined;
}
