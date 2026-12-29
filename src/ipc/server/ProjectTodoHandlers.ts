import { convertTopic } from "../../domain/projects/projectChatTopic";
import { answer, discuss } from "../../domain/projects/projectTodoRecommendation";
import { activate } from "../../domain/projects/projectTodoAttention";
import { archivePage, lookup, related, mutateUser } from "../../domain/projects/projectTodos";
import { complete } from "../../domain/projects/projectTodoUserCompletion";
import { globalProjectPaths } from "../../domain/projects/projectTodoAssociations";
import { completeLinked } from "../../domain/projects/projectTodoResolution";
import { ProjectTodoRpc } from "../protocol/ProjectTodoRpc";
import { Stream } from "effect";
import {
  focus,
  observeDiscussed,
  readFocusSource,
} from "../../domain/cake-chats/sharedTodoConversation";

export const projectTodoHandlers = ProjectTodoRpc.of({
  "projectTodos.observeDiscussed": () => Stream.unwrap(observeDiscussed()),
  "projectTodos.focus": ({ sessionId, scope, id, before }) => focus(sessionId, scope, id, before),
  "projectTodos.focusSource": ({ sessionId, scope, id, ref, offset }) =>
    readFocusSource(sessionId, scope, id, ref, offset),
  "projectTodos.convertTopic": convertTopic,
  "projectTodos.archive": ({ scope, query, offset, limit }) =>
    archivePage(scope, query, offset, limit, true),
  "projectTodos.lookup": ({ scope, ids }) => lookup(scope, ids),
  "projectTodos.related": ({ scope, keys }) => related(scope, keys),
  "projectTodos.globalProjectPaths": ({ ids }) => globalProjectPaths(ids ?? []),
  "projectTodos.reconcile": ({ scope }) => completeLinked(scope),
  "projectTodos.discussRecommendation": ({ scope, id }) => discuss(scope, id),
  "projectTodos.answerRecommendation": ({ scope, id, choice, skips }) =>
    answer(scope, id, choice, skips),
  "projectTodos.activateAttention": ({ scope, id, expectedRevision }) =>
    activate(scope, id, expectedRevision),
  "projectTodos.mutateUser": ({ scope, mutation }) =>
    mutation._tag === "SetState" && mutation.state === "done"
      ? complete(scope, mutation.id, mutation.expectedRevision)
      : mutateUser(scope, mutation),
});
