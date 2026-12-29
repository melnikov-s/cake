import { ChatTopicId } from "../../contracts/cake-chats/chat-memory";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  ProjectTodo,
  ProjectTodoCreate,
  ProjectTodoListInput,
  ProjectTodoUserMutation,
  ProjectTodos,
} from "../../contracts/projects/project-todos";
import { ProjectError } from "../../contracts/projects/project-error";
import { AttentionActivation } from "../../contracts/projects/attention-activation";
import {
  MessageReadInput,
  MessageReadResult,
} from "../../contracts/conversations/message-reference";
import {
  DiscussedTodosUpdate,
  SharedTodoPage,
} from "../../contracts/projects/shared-todo-conversation";

const scope = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096));
const pageIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const ProjectTodoRpc = RpcGroup.make(
  Rpc.make("projectTodos.observeDiscussed", {
    success: DiscussedTodosUpdate,
    error: ProjectError,
    stream: true,
  }),
  Rpc.make("projectTodos.focus", {
    payload: Schema.Struct({
      sessionId: Schema.String,
      scope,
      id: ProjectTodo.fields.id,
      before: Schema.optionalKey(Schema.String),
    }),
    success: SharedTodoPage,
    error: ProjectError,
  }),
  Rpc.make("projectTodos.focusSource", {
    payload: Schema.Struct({
      sessionId: Schema.String,
      scope,
      id: ProjectTodo.fields.id,
      ref: MessageReadInput.fields.ref,
      offset: pageIndex,
    }),
    success: MessageReadResult,
    error: ProjectError,
  }),
  Rpc.make("projectTodos.archive", {
    payload: Schema.Struct({
      scope,
      query: ProjectTodoListInput.fields.query,
      offset: ProjectTodoListInput.fields.offset,
      limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
    }),
    success: Schema.Struct({
      items: Schema.Array(ProjectTodo).check(Schema.isMaxLength(100)),
      total: pageIndex,
      offset: pageIndex,
      nextOffset: Schema.NullOr(pageIndex),
    }),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.lookup", {
    payload: Schema.Struct({
      scope,
      ids: Schema.Array(ProjectTodo.fields.id).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(100),
      ),
    }),
    success: Schema.Array(ProjectTodo).check(Schema.isMaxLength(100)),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.related", {
    payload: Schema.Struct({
      scope,
      keys: Schema.Array(Schema.String.check(Schema.isMaxLength(8192))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(100),
      ),
    }),
    success: Schema.Array(ProjectTodo).check(Schema.isMaxLength(100)),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.globalProjectPaths", {
    payload: Schema.Struct({
      ids: Schema.optionalKey(Schema.Array(ProjectTodo.fields.id).check(Schema.isMaxLength(100))),
    }),
    success: Schema.Record(Schema.String, Schema.String),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.convertTopic", {
    payload: Schema.Struct({
      scope: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      topicId: ChatTopicId,
      title: ProjectTodoCreate.fields.title,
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
      id: ProjectTodo.fields.id,
    }),
    success: Schema.NullOr(Schema.Struct({ turnId: Schema.String })),
    error: ProjectError,
  }),
  Rpc.make("projectTodos.answerRecommendation", {
    payload: Schema.Struct({
      scope,
      id: ProjectTodo.fields.id,
      choice: Schema.Literals(["skip", "keep"]),
      /** How often the to-do was skipped before, as the window showed it. */
      skips: pageIndex,
    }),
    success: Schema.Void,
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
