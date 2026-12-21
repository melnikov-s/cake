import { Schema } from "effect";

export const ProjectChatPausedTurn = Schema.Struct({ taskId: Schema.Int });
export interface ProjectChatPausedTurn extends Schema.Schema.Type<typeof ProjectChatPausedTurn> {}

export const ProjectChatRecoveryRequest = Schema.Struct({
  taskId: ProjectChatPausedTurn.fields.taskId,
  action: Schema.Literals(["continue", "stop"]),
});
export interface ProjectChatRecoveryRequest extends Schema.Schema.Type<
  typeof ProjectChatRecoveryRequest
> {}

export const projectChatPausedMessage =
  "Choose whether to continue or stop the paused Project Chat turn.";
