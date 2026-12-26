import { Model, child, id, observable, transient } from "r-state-tree";
import type { ModelOption as ModelOptionRecord } from "../../contracts/conversations/session-contract";
import { ModelOption } from "./ModelOption";

/** The models one or more session runtimes offer. Extensions can give a runtime its own. */
export class ModelOptionCatalog extends Model {
  @id id = "";
  integration: string | undefined;
  @child(ModelOption) options: ModelOption[] = observable([]);
  /** What `options` was made from, to recognize another session's equal list. */
  @transient records: readonly ModelOptionRecord[] = [];
}
