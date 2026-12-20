import { ProjectChatTopic } from "../../contracts/cake-chats/project-chat-topic";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  ProjectTodoRecommendation,
  ProjectTodoUserMutation,
  ProjectTodos,
} from "../../contracts/projects/project-todos";
import { ProjectError } from "../../contracts/projects/project-error";
import { AttentionActivation } from "../../contracts/projects/attention-activation";

export const ProjectTodoRpc = RpcGroup.make(
  Rpc.make("projectTodos.globalProjectPaths", {
    payload: Schema.Struct({}),
    success: Schema.Record(Schema.String, Schema.String),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.convertTopic", {
    payload: Schema.Struct({
      scope: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      topic: ProjectChatTopic,
    }),
    success: Schema.String.check(Schema.isUUID(4)),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.reconcile", {
    payload: Schema.Struct({
      scope: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
    }),
    success: Schema.Void,
    error: ProjectError,
  }),
  Rpc.make("projectTodos.discussRecommendation", {
    payload: Schema.Struct({
      scope: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      expected: ProjectTodoRecommendation,
    }),
    success: Schema.NullOr(Schema.Struct({ turnId: Schema.String })),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.activateAttention", {
    payload: Schema.Struct({
      scope: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      id: Schema.String.check(Schema.isUUID(4)),
      expectedRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
    success: AttentionActivation,
    error: ProjectError,
  }),
  Rpc.make("projectTodos.mutateUser", {
    payload: Schema.Struct({
      /** A registered Project path, or CAKE_CHAT_TODO_SCOPE for global Cake Chat's own list. */
      scope: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      mutation: ProjectTodoUserMutation,
    }),
    success: ProjectTodos,
    error: ProjectError,
  }),
);
