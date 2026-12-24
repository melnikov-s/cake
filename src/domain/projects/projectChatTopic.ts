import { Effect } from "effect";
import { ProjectError } from "../../contracts/projects/project-error";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { chatStorage } from "../cake-chats/chatForks";
import { promoteTopic } from "../cake-chats/chatMemoryFiling";

/** Makes a to-do of a Project Chat topic, with everything said about it. */
export const convertTopic = Effect.fn("ProjectTodos.convertTopic")(function* ({
  scope,
  topicId,
  title,
}: {
  readonly scope: string;
  readonly topicId: string;
  readonly title: string;
}) {
  if (!(yield* ApplicationState).snapshot().projects.some((project) => project.path === scope))
    return yield* new ProjectError({ operation: "convertTopic", message: "Unknown project" });
  const chatId = projectChatSessionId(scope);
  const failed = Effect.mapError(
    ({ message }: { readonly message: string }) =>
      new ProjectError({ operation: "convertTopic", message }),
  );
  const storage = yield* chatStorage(chatId).pipe(failed);
  if (!storage)
    return yield* new ProjectError({
      operation: "convertTopic",
      message: "This Project Chat has no topics yet",
    });
  const { todoId } = yield* promoteTopic(
    { scope: { chatId }, executingTurnIds: () => Effect.succeed([]) },
    { topicId, title },
  ).pipe(Effect.provideContext(storage), failed);
  return todoId;
});
