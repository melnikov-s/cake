import { Model, transient } from "r-state-tree";
import type { TutorState } from "../../contracts/tutor/tutor-state";

export class TutorLearning extends Model {
  @transient state: TutorState | undefined;
  @transient error: string | undefined;
}
