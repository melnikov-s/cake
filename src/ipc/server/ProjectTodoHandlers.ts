import { convertTopic } from "../../domain/projects/projectChatTopic";
import { discussRecommendation } from "../../domain/projects/projectTodoRecommendation";
import { activate } from "../../domain/projects/projectTodoAttention";
import { mutateUser } from "../../domain/projects/projectTodos";
import { complete } from "../../domain/projects/projectTodoUserCompletion";
import { globalProjectPaths } from "../../domain/projects/projectTodoAssociations";
import { completeLinked } from "../../domain/projects/projectTodoResolution";
import { ProjectTodoRpc } from "../protocol/ProjectTodoRpc";

export const projectTodoHandlers = ProjectTodoRpc.of({
  "projectTodos.globalProjectPaths": () => globalProjectPaths(),
  "projectTodos.convertTopic": ({ scope, topic }) => convertTopic(scope, topic),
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
