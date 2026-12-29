import { Effect } from "effect";
import { ProjectError } from "../../contracts/projects/project-error";
import type { SubagentProjectReads } from "../../contracts/subagents/subagent-project-reads";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import * as projectTodoAssociations from "../projects/projectTodoAssociations";
import { projectChatSessionId } from "./cakeChatLocations";
import { makeProjectMemoryReads } from "./chatMemoryControl";
import { allowedTodoProject } from "./sharedTodoConversation";

type ReadServices =
  | Effect.Services<ReturnType<typeof allowedTodoProject>>
  | Effect.Services<ReturnType<typeof projectTodoAssociations.list>>
  | Effect.Services<ReturnType<typeof projectTodoAssociations.read<never, never>>>;

/**
 * What a read-only subagent can look up in the project it was started for. The project is fixed
 * here, never taken from a call. Each call checks again that Cake still has it and may read it.
 */
export function makeSubagentProjectReads(
  projectPath: string,
  executingTurnIds: () => Effect.Effect<readonly string[]>,
  /** Undefined in a host without saved dialogue. */
  memory: ChatMemoryStorage["Service"] | undefined,
  run: <A, E>(
    effect: Effect.Effect<A, E, ReadServices>,
    options: { readonly signal: AbortSignal },
  ) => Promise<A>,
): SubagentProjectReads {
  const projectChatId = projectChatSessionId(projectPath);
  const authorize = Effect.fn("SubagentProjectReads.authorize")(function* (
    requested = projectPath,
  ) {
    if (requested !== projectPath || !(yield* allowedTodoProject(projectChatId, projectPath)))
      return yield* new ProjectError({
        operation: "subagentProjectReads",
        message: "A subagent can only read the project it was started for.",
      });
  });
  return {
    todos: {
      list: (input, signal) =>
        run(
          Effect.andThen(
            authorize(input.projectPath),
            projectTodoAssociations.list(projectPath, input),
          ),
          { signal },
        ),
      read: (ids, signal) =>
        run(
          Effect.andThen(
            authorize(),
            projectTodoAssociations.read(ids, (found) =>
              Effect.succeed(new Map(found.map((id) => [id, projectPath]))),
            ),
          ),
          { signal },
        ),
    },
    ...(memory
      ? {
          memory: makeProjectMemoryReads(projectChatId, executingTurnIds, (effect, options) =>
            run(
              Effect.andThen(authorize(), Effect.provideService(effect, ChatMemoryStorage, memory)),
              options,
            ),
          ),
        }
      : null),
  };
}
