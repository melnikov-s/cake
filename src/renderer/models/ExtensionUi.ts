import { Model, observable } from "r-state-tree";
import type {
  ExtensionUiState,
  ResourceDiagnostic,
} from "../../contracts/conversations/session-contract";

export interface ExtensionCompanionProjection {
  id: string;
  name: string;
  slot: "composer.above";
  moduleUrl: string;
  actions: readonly string[];
  state: unknown;
}

/** Passive renderer projection of session-bound Pi Extension UI state. */
export class ExtensionUi extends Model {
  title: string | undefined;
  readonly statuses: Array<ExtensionUiState["statuses"][number]> = observable([]);
  readonly companions: ExtensionCompanionProjection[] = observable([]);
  readonly compatibilityDiagnostics: ResourceDiagnostic[] = observable([]);
}
