import { convertTopic } from "../../domain/projects/projectChatTopic";
import { discussRecommendation } from "../../domain/projects/projectTodoRecommendation";
import { activate } from "../../domain/projects/projectTodoAttention";
import { archivePage, lookup, related, mutateUser } from "../../domain/projects/projectTodos";
import { complete } from "../../domain/projects/projectTodoUserCompletion";
import { globalProjectPaths } from "../../domain/projects/projectTodoAssociations";
import { completeLinked } from "../../domain/projects/projectTodoResolution";
import { ProjectTodoRpc } from "../protocol/ProjectTodoRpc";
import { focusPage, readFocusSource } from "../../domain/cake-chats/sharedTodoConversation";
import type { CakeChatRuntimeConfiguration } from "../../services/pi-durable/CakeChatConfiguration";

export const makeProjectTodoHandlers = (configuration: CakeChatRuntimeConfiguration) =>
  ProjectTodoRpc.of({
    "projectTodos.focus": ({ sessionId, scope, id, before }) =>
      focusPage(sessionId, scope, id, configuration, before),
    "projectTodos.focusSource": ({ sessionId, scope, id, ref, offset }) =>
      readFocusSource(sessionId, scope, id, ref, offset),
    "projectTodos.convertTopic": ({ scope, topic }) => convertTopic(scope, topic),
    "projectTodos.archive": ({ scope, query, offset, limit }) =>
      archivePage(scope, query, offset, limit, true),
    "projectTodos.lookup": ({ scope, ids }) => lookup(scope, ids),
    "projectTodos.related": ({ scope, keys }) => related(scope, keys),
    "projectTodos.globalProjectPaths": ({ ids }) => globalProjectPaths(ids ?? []),
    "projectTodos.reconcile": ({ scope }) => completeLinked(scope),
    "projectTodos.discussRecommendation": ({ scope, expected }) =>
      discussRecommendation(scope, expected),
    "projectTodos.activateAttention": ({ scope, id, expectedRevision }) =>
      activate(scope, id, expectedRevision),
    "projectTodos.mutateUser": ({ scope, mutation }) =>
      mutation._tag === "SetState" && mutation.state === "done"
        ? complete(scope, mutation.id, mutation.expectedRevision)
        : mutateUser(scope, mutation),
  });
