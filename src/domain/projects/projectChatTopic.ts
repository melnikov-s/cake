import { Effect } from "effect";
import type { ProjectChatTopic } from "../../contracts/cake-chats/project-chat-topic";
import { ProjectError } from "../../contracts/projects/project-error";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { ApplicationState } from "../../services/storage/ApplicationState";

export const convertTopic = Effect.fn("ProjectTodos.convertTopic")(
  function* (scope: string, topic: ProjectChatTopic) {
    if (!(yield* ApplicationState).snapshot().projects.some((project) => project.path === scope))
      return yield* new ProjectError({ operation: "convertTopic", message: "Unknown project" });
    const handle = yield* (yield* CakeSessionRuntimes).acquireSession(projectChatSessionId(scope));
    if (!handle.convertTopic)
      return yield* new ProjectError({
        operation: "convertTopic",
        message: "Project Chat is unavailable",
      });
    return yield* handle.convertTopic(topic);
  },
  (effect) =>
    effect.pipe(
      Effect.scoped,
      Effect.mapError(
        (error) => new ProjectError({ operation: "convertTopic", message: error.message }),
      ),
    ),
);
