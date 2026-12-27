import { Schema } from "effect";
import { SessionPurpose } from "./session-purpose";
import { promptFilesSchema } from "../conversations/prompt-files";
import { CakeModelSelection } from "../model-presets/cake-model-selection";
import { ResultDelivery } from "../conversations/result-delivery";

/** Which to-do a session started by a permanent chat belongs to. */
export const sessionTodoFields = {
  todoId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
  newTodo: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "true for new work: makes a to-do for this session" }),
  ),
};
export const oneSessionTodo = Schema.makeFilter<{
  readonly todoId?: string;
  readonly newTodo?: boolean;
}>(
  ({ todoId, newTodo }) =>
    todoId === undefined || newTodo !== true || "Pass todoId or newTodo: true, not both",
);
export const SessionTodoChoice = Schema.Struct(sessionTodoFields).check(oneSessionTodo);

export const projectSessionCreateInputSchema = Schema.Struct({
  purpose: Schema.optionalKey(SessionPurpose),
  todoId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
  name: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
  promptFiles: Schema.optionalKey(promptFilesSchema),
  initialPrompt: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(100_000))),
  model: Schema.optionalKey(CakeModelSelection),
  resultDelivery: Schema.optionalKey(ResultDelivery),
  worktreeName: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/)),
  ),
});
export type ProjectSessionCreateInput = typeof projectSessionCreateInputSchema.Type;
