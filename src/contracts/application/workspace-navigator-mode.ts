import { Schema } from "effect";

export const WorkspaceNavigatorMode = Schema.Literals([
  "todos",
  "automations",
  "sessions",
  "my-sessions",
]);
export type WorkspaceNavigatorMode = typeof WorkspaceNavigatorMode.Type;

export const WorkspaceNavigatorInput = Schema.Struct({
  visible: Schema.optionalKey(Schema.Boolean),
  mode: Schema.optionalKey(WorkspaceNavigatorMode),
});
